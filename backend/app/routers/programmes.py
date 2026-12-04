from fastapi import APIRouter, Depends, HTTPException, status
from motor.motor_asyncio import AsyncIOMotorDatabase
from pydantic import BaseModel
from pymongo import ReturnDocument

from app.core.database import get_database
from app.deps import require_edit
from app.models.programme import ProgrammeCreate, ProgrammeImage, ProgrammeOut, ProgrammeUpdate

router = APIRouter(tags=["programmes"])


# ── Public endpoints ───────────────────────────────────────────────────────


@router.get("/api/programmes", response_model=list[ProgrammeOut])
async def list_programmes(db: AsyncIOMotorDatabase = Depends(get_database)):
    docs = await db.programmes.find().sort("num", 1).to_list(length=None)
    return docs


@router.get("/api/programmes/{slug}", response_model=ProgrammeOut)
async def get_programme(slug: str, db: AsyncIOMotorDatabase = Depends(get_database)):
    doc = await db.programmes.find_one({"slug": slug})
    if doc is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Programme not found")
    return doc


# ── Admin endpoints ────────────────────────────────────────────────────────


@router.post(
    "/api/admin/programmes",
    response_model=ProgrammeOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_edit("programmes"))],
)
async def create_programme(body: ProgrammeCreate, db: AsyncIOMotorDatabase = Depends(get_database)):
    existing = await db.programmes.find_one({"slug": body.slug})
    if existing is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "A programme with that slug already exists")

    count = await db.programmes.count_documents({})
    num = str(count + 1).zfill(2)

    doc = {**body.model_dump(), "num": num}
    result = await db.programmes.insert_one(doc)
    return await db.programmes.find_one({"_id": result.inserted_id})


@router.patch(
    "/api/admin/programmes/{slug}",
    response_model=ProgrammeOut,
    dependencies=[Depends(require_edit("programmes"))],
)
async def update_programme(
    slug: str, body: ProgrammeUpdate, db: AsyncIOMotorDatabase = Depends(get_database)
):
    changes = {k: v for k, v in body.model_dump(exclude_unset=True).items()}
    if body.images is not None:
        changes["images"] = [img.model_dump() for img in body.images]
    if not changes:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "No fields to update")

    result = await db.programmes.find_one_and_update(
        {"slug": slug}, {"$set": changes}, return_document=ReturnDocument.AFTER
    )
    if result is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Programme not found")
    return result


# ── Bulk import ────────────────────────────────────────────────────────────


class ProgrammeImportRow(BaseModel):
    """One row in a bulk-import payload.  Matches the shape exported by the frontend."""

    slug: str
    icon: str
    title: str
    teaser: str = ""
    body: str = ""
    images: list[ProgrammeImage] = []


class ProgrammeImportOneResult(BaseModel):
    status: str  # "created" | "updated"
    slug: str
    num: str
    images: int


class ProgrammeImportPayload(BaseModel):
    programmes: list[ProgrammeImportRow]


class ProgrammeImportResult(BaseModel):
    created: int
    updated: int
    errors: list[str]


@router.post(
    "/api/admin/programmes/import",
    response_model=ProgrammeImportResult,
    dependencies=[Depends(require_edit("programmes"))],
)
async def import_programmes(
    body: ProgrammeImportPayload, db: AsyncIOMotorDatabase = Depends(get_database)
):
    """Upsert a list of programmes by slug.

    - If a programme with the given slug already exists it is updated
      (title, icon, teaser, body, images are all overwritten).
    - If the slug does not exist a new programme is created and assigned
      the next sequential number.
    - Each row is processed independently; a failure on one row is recorded
      in ``errors`` and processing continues.
    """
    created = 0
    updated = 0
    errors: list[str] = []

    for row in body.programmes:
        try:
            existing = await db.programmes.find_one({"slug": row.slug})

            if existing:
                # Update all importable fields (title included, unlike the
                # regular PATCH which only updates icon/teaser/body/images).
                await db.programmes.update_one(
                    {"slug": row.slug},
                    {
                        "$set": {
                            "title": row.title,
                            "icon": row.icon,
                            "teaser": row.teaser,
                            "body": row.body,
                            "images": [img.model_dump() for img in row.images],
                        }
                    },
                )
                updated += 1
            else:
                count = await db.programmes.count_documents({})
                num = str(count + 1).zfill(2)
                await db.programmes.insert_one(
                    {
                        "slug": row.slug,
                        "num": num,
                        "title": row.title,
                        "icon": row.icon,
                        "teaser": row.teaser,
                        "body": row.body,
                        "images": [img.model_dump() for img in row.images],
                    }
                )
                created += 1

        except Exception as exc:  # noqa: BLE001
            errors.append(f"{row.slug}: {exc}")

    return ProgrammeImportResult(created=created, updated=updated, errors=errors)


@router.post(
    "/api/admin/programmes/import-row",
    response_model=ProgrammeImportOneResult,
    dependencies=[Depends(require_edit("programmes"))],
)
async def import_programme_row(
    row: ProgrammeImportRow, db: AsyncIOMotorDatabase = Depends(get_database)
):
    """Upsert ONE programme by slug.

    The import screen calls this once per programme so it can show real
    progress, per-row failures and a "retry the ones that failed" button.
    ``row.images`` is the final list the client wants stored: the client has
    already resolved which photos are added, replaced, kept or removed (it
    showed that diff in the preview), so the list is stored as sent.
    """
    fields = {
        "title": row.title,
        "icon": row.icon,
        "teaser": row.teaser,
        "body": row.body,
        "images": [img.model_dump() for img in row.images],
    }
    seen: set[str] = set()
    for img in row.images:
        if img.id in seen:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Duplicate photo id: {img.id}")
        seen.add(img.id)

    existing = await db.programmes.find_one({"slug": row.slug})
    if existing:
        await db.programmes.update_one({"slug": row.slug}, {"$set": fields})
        return ProgrammeImportOneResult(
            status="updated", slug=row.slug, num=existing["num"], images=len(row.images)
        )

    # Highest existing number + 1 (count + 1 can collide after a deletion).
    last = await db.programmes.find_one(sort=[("num", -1)])
    num = str(int(last["num"]) + 1 if last and str(last.get("num", "")).isdigit() else 1).zfill(2)
    await db.programmes.insert_one({"slug": row.slug, "num": num, **fields})
    return ProgrammeImportOneResult(status="created", slug=row.slug, num=num, images=len(row.images))
