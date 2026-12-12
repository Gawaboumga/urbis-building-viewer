"""Reads UrbIS 3D faces (buildings + engineering works) from the GeoPackage.

Face layers are discovered from `gpkg_contents` instead of being hard-coded, because the
engineering-work layer and its solid-id column are named differently from the building ones.
"""
import logging
from collections.abc import Iterator
from dataclasses import dataclass
from functools import cache

from geoalchemy2 import Geometry, load_spatialite_gpkg
from shapely import wkb
from sqlalchemy import Date, Integer, String, create_engine, select, text
from sqlalchemy.event import listen
from sqlalchemy.orm import DeclarativeBase, Session, mapped_column

from app.core.models import BuildingFace, BuildingSolid
from app.core.settings import Settings
from app.enums.building_face_type import BuildingFaceType
from app.enums.construction_kind import ConstructionKind

log = logging.getLogger(__name__)

engine = create_engine(f"gpkg:///{Settings.URBIS_3D_CONSTRUCTION_GEO_PACKAGE_PATH}", echo=False)
listen(engine, "connect", load_spatialite_gpkg)

SolidKey = tuple[ConstructionKind, int]


class Base(DeclarativeBase):
    pass


@dataclass(frozen=True)
class FaceLayer:
    kind: ConstructionKind
    table: str
    pk_column: str
    geometry_column: str
    solid_column: str
    # Optional attribute columns (actual names in the layer, or None when absent)
    inspire_column: str | None
    type_column: str | None
    details_column: str | None
    begin_column: str | None
    end_column: str | None


def _find(columns: list[str], name: str) -> str | None:
    return next((c for c in columns if c.upper() == name), None)


def discover_face_layers() -> list[FaceLayer]:
    """Every feature table whose name ends with 'faces' (e.g. BuildingFaces, EngineeringWorkFaces)."""
    layers: list[FaceLayer] = []
    with engine.connect() as conn:
        rows = conn.execute(text(
            "SELECT c.table_name, g.column_name FROM gpkg_contents c "
            "JOIN gpkg_geometry_columns g ON g.table_name = c.table_name "
            "WHERE c.data_type = 'features'"
        )).all()
        for table, geometry_column in rows:
            if not table.lower().endswith('faces'):
                continue
            info = conn.exec_driver_sql(f'PRAGMA table_info("{table}")').all()
            columns = [r[1] for r in info]
            pk = next((r[1] for r in info if r[5]), None)
            solid = next((c for c in columns if c.upper().endswith('SOLID_ID')), None)
            if pk is None or solid is None:
                log.warning('Skipping face layer %s (pk=%s, solid column=%s)', table, pk, solid)
                continue
            kind = ConstructionKind.ENGINEERING_WORK if 'engineering' in table.lower() else ConstructionKind.BUILDING
            layers.append(FaceLayer(
                kind=kind, table=table, pk_column=pk, geometry_column=geometry_column, solid_column=solid,
                inspire_column=_find(columns, 'INSPIRE_ID'), type_column=_find(columns, 'TYPE'),
                details_column=_find(columns, 'DETAILSLEVEL'),
                begin_column=_find(columns, 'BEGINLIFE'), end_column=_find(columns, 'ENDLIFE'),
            ))
    log.info('Discovered face layers: %s', [(l.table, l.kind.slug) for l in layers])
    return layers


@cache
def _face_model(layer: FaceLayer):
    """ORM class for a discovered layer (cached: a table can only be mapped once per Base)."""
    attrs = {
        '__tablename__': layer.table,
        'id': mapped_column(layer.pk_column, Integer, primary_key=True),
        'geometry': mapped_column(layer.geometry_column, Geometry('MULTIPOLYGON')),
        'solid_id': mapped_column(layer.solid_column, String),
    }
    optional = {
        'inspire_id': (layer.inspire_column, String), 'type': (layer.type_column, String),
        'details_level': (layer.details_column, Integer),
        'begin_life': (layer.begin_column, Date), 'end_life': (layer.end_column, Date),
    }
    for attr, (column, sa_type) in optional.items():
        if column is not None:
            attrs[attr] = mapped_column(column, sa_type)
    return type(f'GPKG_{layer.table}', (Base,), attrs)


def read_inspire_id(uri: str | None) -> int | None:
    """'https://databrussels.be/id/buildingface/123' -> 123 (works for every INSPIRE namespace)."""
    if not uri:
        return None
    tail = uri.rstrip('/').rsplit('/', 1)[-1]
    return int(tail) if tail.isdigit() else None


def _face_type(value: str | None) -> BuildingFaceType:
    return BuildingFaceType.__members__.get((value or '').upper(), BuildingFaceType.OTHER)


def read_faces(solids: dict[SolidKey, BuildingSolid]) -> Iterator[BuildingFace]:
    """Yields faces of every layer and fills `solids` with one point per solid.

    The solid point is the centroid of its ground surface, or of its first face when the solid
    has no ground surface (frequent for engineering works such as bridges).
    """
    grounded: set[SolidKey] = set()
    for layer in discover_face_layers():
        model = _face_model(layer)
        count = 0
        with Session(engine) as session:
            for row in session.execute(select(model)).yield_per(1000).scalars():
                solid_id = read_inspire_id(row.solid_id)
                if solid_id is None:
                    continue
                key = (layer.kind, solid_id)
                solid = solids.get(key)
                if solid is None:
                    solid = solids[key] = BuildingSolid(kind=layer.kind, building_solid_id=solid_id, geometry=None)

                face_type = _face_type(getattr(row, 'type', None))
                if row.geometry is not None and key not in grounded:
                    is_ground = face_type == BuildingFaceType.GROUNDSURFACE
                    if is_ground or solid.geometry is None:
                        solid.geometry = wkb.loads(row.geometry.data).centroid
                        if is_ground:
                            grounded.add(key)

                yield BuildingFace(
                    kind=layer.kind,
                    id=row.id,
                    building_face_id=read_inspire_id(getattr(row, 'inspire_id', None)) or row.id,
                    building_solid_id=solid_id,
                    type=face_type,
                    details_level=getattr(row, 'details_level', None),
                    begin_validity=getattr(row, 'begin_life', None),
                    end_validity=getattr(row, 'end_life', None),
                    geometry=row.geometry,
                )
                count += 1
        log.info('Read %s faces from %s (%s)', count, layer.table, layer.kind.slug)
