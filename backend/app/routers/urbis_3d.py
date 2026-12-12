from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from geoalchemy2.functions import ST_DWithin, ST_Distance, ST_Intersects, ST_Within
from geoalchemy2.shape import from_shape, to_shape
from shapely.geometry import mapping, Point, box
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import LAMBERT_72_SRID
from app.core.deps import get_db
from app.core.models import BuildingFace, BuildingSolid
from app.enums.building_face_type import BuildingFaceType
from app.enums.construction_kind import ConstructionKind, ConstructionKindSlug
from app.schemas import requests, responses
from app.utils import compute_polygon_area, transform_geometry

api_router = APIRouter(prefix='')

MAX_BBOX_RESULTS = 100


def _face_properties(face: BuildingFace) -> dict[str, Any]:
    return {
        'building_face_id': face.building_face_id,
        'building_solid_id': face.building_solid_id,
        'kind': ConstructionKind(face.kind).slug,
        'type': BuildingFaceType(face.type).name,
        'details_level': face.details_level,
        'begin_validity': face.begin_validity,
        'end_validity': face.end_validity,
    }


def _solid_feature(solid: BuildingSolid, destination_srid: int | None, **extra: Any) -> responses.Feature:
    geom = to_shape(solid.geometry)
    if destination_srid is not None:
        geom = transform_geometry(geom, LAMBERT_72_SRID, destination_srid)
    return responses.Feature(
        type='Feature',
        geometry=mapping(geom),
        properties={'building_solid_id': solid.building_solid_id, 'kind': ConstructionKind(solid.kind).slug, **extra},
    )


def _kind_filter(kinds: list[ConstructionKindSlug] | None):
    if not kinds:
        return None
    return BuildingSolid.kind.in_([int(ConstructionKind.from_slug(k)) for k in kinds])


@api_router.post('/building_solid')
async def get_building_solid(building_solid: requests.BuildingSolid, db: AsyncSession = Depends(get_db)) -> responses.FeatureCollection:
    kind = ConstructionKind.from_slug(building_solid.kind)
    stmt = select(BuildingFace).where(
        BuildingFace.kind == int(kind),
        BuildingFace.building_solid_id == building_solid.building_solid_id,
    )
    faces = (await db.execute(stmt)).scalars().all()
    if not faces:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f'{kind.slug} {building_solid.building_solid_id} not found')

    features = []
    for face in faces:
        geom = to_shape(face.geometry)
        properties = _face_properties(face)
        if building_solid.compute_area:
            # Lambert 72 is a metric projected CRS: planar area in metres².
            try:
                properties['area'] = compute_polygon_area(geom)
            except Exception:
                properties['area'] = 0
        if building_solid.destination_srid is not None:
            geom = transform_geometry(geom, LAMBERT_72_SRID, building_solid.destination_srid)
        features.append(responses.Feature(type='Feature', geometry=mapping(geom), properties=properties))

    return responses.FeatureCollection(type='FeatureCollection', features=features)


@api_router.post('/bbox')
async def search_building_solids_by_bbox(search: requests.SearchBuildingSolidByBbox, db: AsyncSession = Depends(get_db)) -> responses.FeatureCollection:
    """Solids (buildings and engineering works) intersecting / within a bounding box."""
    limit = min(search.limit or MAX_BBOX_RESULTS, MAX_BBOX_RESULTS)

    bbox_poly = box(search.west, search.south, search.east, search.north)
    if search.source_srid is not None:
        bbox_poly = transform_geometry(bbox_poly, search.source_srid, LAMBERT_72_SRID)
    bbox_geom = from_shape(bbox_poly, srid=LAMBERT_72_SRID)

    predicate = ST_Within if search.predicate == 'within' else ST_Intersects
    stmt = select(BuildingSolid).where(predicate(BuildingSolid.geometry, bbox_geom)).limit(limit)
    if (kind_filter := _kind_filter(search.kinds)) is not None:
        stmt = stmt.where(kind_filter)

    solids = (await db.execute(stmt)).scalars().all()
    return responses.FeatureCollection(
        type='FeatureCollection',
        features=[_solid_feature(s, search.destination_srid) for s in solids],
    )


@api_router.post('/nearby')
async def search_building_solid_by_distance(search: requests.SearchBuildingSolidByDistance, db: AsyncSession = Depends(get_db)) -> responses.FeatureCollection:
    point = Point(search.x72, search.y72)
    if search.source_srid is not None:
        point = transform_geometry(point, search.source_srid, LAMBERT_72_SRID)
    point_geom = from_shape(point, srid=LAMBERT_72_SRID)

    distance = ST_Distance(BuildingSolid.geometry, point_geom)
    stmt = select(BuildingSolid, distance.label('distance')).where(ST_DWithin(BuildingSolid.geometry, point_geom, search.distance))
    if (kind_filter := _kind_filter(search.kinds)) is not None:
        stmt = stmt.where(kind_filter)
    if search.ordered_by_distance is not None:
        stmt = stmt.order_by(distance if search.ordered_by_distance else distance.desc())

    rows = await db.execute(stmt)
    return responses.FeatureCollection(
        type='FeatureCollection',
        features=[_solid_feature(solid, search.destination_srid, distance=d) for solid, d in rows],
    )
