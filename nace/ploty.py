from __future__ import annotations

import math
import sys
import threading
from functools import lru_cache

import dash_mantine_components as dmc
import duckdb
import numpy as np
import pandas as pd
import plotly.express as px
import plotly.figure_factory as ff

from dash import Dash, Input, Output, State, dcc, html


import os

DB_PATH = os.environ.get(
    "ENTERPRISE_DB_PATH",
    "enterprise_data.duckdb",
)

URL_BASE_PATHNAME = os.environ.get(
    "URL_BASE_PATHNAME",
    "/",
)

# ---------------------------------------------------------------------------
# Source tables (unchanged, read-only)
# ---------------------------------------------------------------------------
SOURCE_ACTIVITY_TABLE = "activity"          # EntityNumber, NaceVersion,
                                            # NaceCode, ActivityGroup,
                                            # Classification
BUILDING_MATCH_TABLE = "enterprise_building_match"   # enterprise_number,
                                                     # building_id
BUILDING_POINTS_TABLE = "building_points"   # id, longitude, latitude
CODE_TABLE = "code"                         # Category, Code, Language,
                                            # Description

# ---------------------------------------------------------------------------
# Derived tables (rebuilt by rebuild_optimised_tables)
# ---------------------------------------------------------------------------
ENTERPRISE_LOCATION_TABLE = "enterprise_location"
ENTERPRISE_FILTER_TABLE = "enterprise_filter"
ENTERPRISE_MAP_TABLE = "enterprise_map_point"
ENTERPRISE_NACE_COUNT_TABLE = "enterprise_nace_count"

ALL_VALUE = "__ALL__"

DEFAULT_NACE_VERSION = "2025"
DEFAULT_NACE_CODE = ALL_VALUE
DEFAULT_ACTIVITY_GROUP = "001"
DEFAULT_CLASSIFICATIONS = ("MAIN",)
DEFAULT_HEX_RESOLUTION = 200

DUCKDB_THREADS = 8
DUCKDB_MEMORY_LIMIT = "8GB"

BELGIUM_CENTER = {
    "lat": 50.5039,
    "lon": 4.4699,
}

# ---------------------------------------------------------------------------
# Zoom / hexagon guards for sparse selections
# ---------------------------------------------------------------------------
# Minimum longitude span used to size the hexagons. Without it, a selection
# with a single coordinate has a zero-width bounding box, which makes plotly
# build one gigantic hexagon and zoom in to street level.
MIN_LON_SPAN_DEGREES = 0.06          # ~4.3 km at Belgian latitudes
MIN_LAT_SPAN_DEGREES = 0.04          # ~4.4 km
# Largest hexagon width we accept, in metres. nx_hexagon is a ratio (the
# longitude span is divided into nx_hexagon columns), so the only way to
# bound the physical width is to raise nx_hexagon until the width fits.
MAX_HEX_WIDTH_METERS = 180.0
# Hard ceiling on nx_hexagon: at country-wide extents the width guarantee
# would otherwise require tens of thousands of hexagons to rasterise.
MIN_HEXAGON_COUNT = 10
MAX_HEXAGON_COUNT = 300
METERS_PER_DEGREE_LATITUDE = 111320.0
BOUNDS_PADDING_RATIO = 0.15          # breathing room around the data
MIN_ZOOM = 11
MAX_ZOOM = 18
DEFAULT_ZOOM = MIN_ZOOM


# ---------------------------------------------------------------------------
# Build phase
# ---------------------------------------------------------------------------
def rebuild_optimised_tables() -> None:
    """Materialise every join and aggregation the UI needs.

    Run it with:  python enterprise_hexbin_app.py --rebuild
    """
    write_connection = duckdb.connect(DB_PATH, read_only=False)

    try:
        write_connection.execute(f"PRAGMA threads={DUCKDB_THREADS}")
        write_connection.execute(
            f"PRAGMA memory_limit='{DUCKDB_MEMORY_LIMIT}'"
        )

        for table_name in (
            ENTERPRISE_NACE_COUNT_TABLE,
            ENTERPRISE_MAP_TABLE,
            ENTERPRISE_FILTER_TABLE,
            ENTERPRISE_LOCATION_TABLE,
        ):
            write_connection.execute(f"DROP TABLE IF EXISTS {table_name}")

        # 1. Enterprise -> coordinates. building_id is dropped on purpose:
        #    two buildings sharing the same point would otherwise create
        #    duplicate rows that the map has to re-deduplicate every click.
        write_connection.execute(
            f"""
            CREATE TABLE {ENTERPRISE_LOCATION_TABLE} AS
            SELECT DISTINCT
                CAST(match.enterprise_number AS VARCHAR) AS EnterpriseNumber,
                CAST(point.longitude AS DOUBLE) AS longitude,
                CAST(point.latitude AS DOUBLE) AS latitude
            FROM {BUILDING_MATCH_TABLE} AS match
            INNER JOIN {BUILDING_POINTS_TABLE} AS point
                ON point.id = match.building_id
            WHERE match.enterprise_number IS NOT NULL
              AND match.building_id IS NOT NULL
              AND point.longitude IS NOT NULL
              AND point.latitude IS NOT NULL
            """
        )

        # 2. Activity rows restricted to geolocated enterprises.
        #    ORDER BY matches the filter order used by every query, so
        #    DuckDB's zone maps skip almost all row groups at scan time.
        write_connection.execute(
            f"""
            CREATE TABLE {ENTERPRISE_FILTER_TABLE} AS
            SELECT DISTINCT
                CAST(activity.EntityNumber AS VARCHAR) AS EnterpriseNumber,
                trim(CAST(activity.NaceVersion AS VARCHAR)) AS NaceVersion,
                upper(trim(CAST(activity.Classification AS VARCHAR)))
                    AS Classification,
                trim(CAST(activity.ActivityGroup AS VARCHAR)) AS ActivityGroup,
                trim(CAST(activity.NaceCode AS VARCHAR)) AS NaceCode
            FROM {SOURCE_ACTIVITY_TABLE} AS activity
            INNER JOIN
            (
                SELECT DISTINCT EnterpriseNumber
                FROM {ENTERPRISE_LOCATION_TABLE}
            ) AS located
                ON located.EnterpriseNumber =
                   CAST(activity.EntityNumber AS VARCHAR)
            WHERE activity.EntityNumber IS NOT NULL
              AND activity.NaceVersion IS NOT NULL
              AND activity.NaceCode IS NOT NULL
              AND activity.ActivityGroup IS NOT NULL
              AND activity.Classification IS NOT NULL
              AND trim(CAST(activity.NaceVersion AS VARCHAR)) <> ''
              AND trim(CAST(activity.NaceCode AS VARCHAR)) <> ''
              AND trim(CAST(activity.ActivityGroup AS VARCHAR)) <> ''
              AND trim(CAST(activity.Classification AS VARCHAR)) <> ''
            ORDER BY
                NaceVersion,
                Classification,
                ActivityGroup,
                NaceCode,
                EnterpriseNumber
            """
        )

        # 3. Fully denormalised map table: filters + coordinates in one row,
        #    so the map callback never joins anything.
        write_connection.execute(
            f"""
            CREATE TABLE {ENTERPRISE_MAP_TABLE} AS
            SELECT
                filters.NaceVersion,
                filters.Classification,
                filters.ActivityGroup,
                filters.NaceCode,
                filters.EnterpriseNumber,
                location.longitude,
                location.latitude
            FROM {ENTERPRISE_FILTER_TABLE} AS filters
            INNER JOIN {ENTERPRISE_LOCATION_TABLE} AS location
                ON location.EnterpriseNumber = filters.EnterpriseNumber
            ORDER BY
                NaceVersion,
                Classification,
                ActivityGroup,
                NaceCode,
                EnterpriseNumber
            """
        )

        # 4. Pre-aggregated counts per (version, group, classification, code),
        #    including the __ALL__ activity group and the __ALL__ NACE code.
        #    Only valid for ONE classification at a time - counts of distinct
        #    enterprises cannot be summed across classifications, so the app
        #    falls back to a live query when several are selected.
        write_connection.execute(
            f"""
            CREATE TABLE {ENTERPRISE_NACE_COUNT_TABLE} AS
            WITH expanded AS
            (
                SELECT
                    NaceVersion,
                    Classification,
                    ActivityGroup,
                    NaceCode,
                    EnterpriseNumber
                FROM {ENTERPRISE_FILTER_TABLE}

                UNION ALL

                SELECT DISTINCT
                    NaceVersion,
                    Classification,
                    '{ALL_VALUE}' AS ActivityGroup,
                    NaceCode,
                    EnterpriseNumber
                FROM {ENTERPRISE_FILTER_TABLE}
            )
            SELECT
                NaceVersion,
                Classification,
                ActivityGroup,
                NaceCode,
                COUNT(DISTINCT EnterpriseNumber) AS CompanyCount
            FROM expanded
            GROUP BY 1, 2, 3, 4

            UNION ALL

            SELECT
                NaceVersion,
                Classification,
                ActivityGroup,
                '{ALL_VALUE}' AS NaceCode,
                COUNT(DISTINCT EnterpriseNumber) AS CompanyCount
            FROM expanded
            GROUP BY 1, 2, 3
            """
        )

        # Only the small lookup table gets an ART index. On the big tables an
        # index costs RAM and rebuild time while pruning worse than the
        # physical sort order already does.
        write_connection.execute(
            f"CREATE INDEX idx_enc_lookup ON {ENTERPRISE_NACE_COUNT_TABLE} "
            "(NaceVersion, Classification, ActivityGroup, NaceCode)"
        )

        for table_name in (
            ENTERPRISE_LOCATION_TABLE,
            ENTERPRISE_FILTER_TABLE,
            ENTERPRISE_MAP_TABLE,
            ENTERPRISE_NACE_COUNT_TABLE,
        ):
            write_connection.execute(f"ANALYZE {table_name}")

        write_connection.execute("CHECKPOINT")
    finally:
        write_connection.close()


if "--rebuild" in sys.argv:
    # Must happen before the read-only handle below: one process cannot open
    # the same file twice with different configurations.
    rebuild_optimised_tables()
    print("Optimised tables rebuilt.")
    sys.exit(0)


# ---------------------------------------------------------------------------
# Read connections: one cursor per thread (Dash serves callbacks threaded).
# ---------------------------------------------------------------------------
_base_connection = duckdb.connect(DB_PATH, read_only=True)
_base_connection.execute(f"PRAGMA threads={DUCKDB_THREADS}")
_base_connection.execute(f"PRAGMA memory_limit='{DUCKDB_MEMORY_LIMIT}'")

_thread_local = threading.local()


def get_connection() -> duckdb.DuckDBPyConnection:
    cursor = getattr(_thread_local, "cursor", None)

    if cursor is None:
        cursor = _base_connection.cursor()
        _thread_local.cursor = cursor

    return cursor


def format_count(value: int) -> str:
    return f"{int(value):,}".replace(",", " ")


def normalise_classifications(
    classifications: list[str] | tuple[str, ...] | None,
) -> tuple[str, ...]:
    if not classifications:
        return ()

    return tuple(
        sorted(
            {
                str(classification).strip().upper()
                for classification in classifications
                if classification is not None
                and str(classification).strip()
            }
        )
    )


def build_label(code: str, descriptions: tuple) -> str:
    parts = [
        str(description).strip()
        for description in descriptions
        if description is not None and str(description).strip()
    ]

    if not parts:
        return code

    return f"{code} - {' / '.join(parts)}"


# ---------------------------------------------------------------------------
# Static options (loaded once at start-up)
# ---------------------------------------------------------------------------
@lru_cache(maxsize=1)
def load_nace_version_options() -> list[dict[str, str]]:
    rows = get_connection().execute(
        f"""
        SELECT DISTINCT NaceVersion
        FROM {ENTERPRISE_FILTER_TABLE}
        ORDER BY NaceVersion
        """
    ).fetchall()

    available_versions = {
        str(version).strip()
        for (version,) in rows
        if version is not None and str(version).strip()
    }

    preferred_order = ["2003", "2008", "2025"]
    ordered_versions = [
        version
        for version in preferred_order
        if version in available_versions
    ]
    ordered_versions.extend(
        sorted(
            version
            for version in available_versions
            if version not in preferred_order
        )
    )

    return [
        {"label": f"NACE {version}", "value": version}
        for version in ordered_versions
    ]


@lru_cache(maxsize=1)
def load_activity_group_options() -> list[dict[str, str]]:
    rows = get_connection().execute(
        f"""
        WITH available_groups AS
        (
            SELECT DISTINCT ActivityGroup
            FROM {ENTERPRISE_FILTER_TABLE}
        ),
        descriptions AS
        (
            SELECT
                trim(CAST(Code AS VARCHAR)) AS ActivityGroup,
                MAX(
                    CASE
                        WHEN upper(CAST(Language AS VARCHAR)) = 'FR'
                        THEN Description
                    END
                ) AS DescriptionFR,
                MAX(
                    CASE
                        WHEN upper(CAST(Language AS VARCHAR)) = 'NL'
                        THEN Description
                    END
                ) AS DescriptionNL
            FROM {CODE_TABLE}
            WHERE lower(CAST(Category AS VARCHAR)) = 'activitygroup'
            GROUP BY trim(CAST(Code AS VARCHAR))
        )
        SELECT
            available_groups.ActivityGroup,
            descriptions.DescriptionFR,
            descriptions.DescriptionNL
        FROM available_groups
        LEFT JOIN descriptions
            ON descriptions.ActivityGroup = available_groups.ActivityGroup
        ORDER BY available_groups.ActivityGroup
        """
    ).fetchall()

    options: list[dict[str, str]] = [
        {"label": "ALL activity groups", "value": ALL_VALUE}
    ]

    for activity_group, description_fr, description_nl in rows:
        activity_group = str(activity_group).strip()
        options.append(
            {
                "label": build_label(
                    activity_group,
                    (description_fr, description_nl),
                ),
                "value": activity_group,
            }
        )

    return options


@lru_cache(maxsize=1)
def load_classification_options() -> list[dict[str, str]]:
    rows = get_connection().execute(
        f"""
        WITH available_classifications AS
        (
            SELECT DISTINCT Classification
            FROM {ENTERPRISE_FILTER_TABLE}
        ),
        descriptions AS
        (
            SELECT
                upper(trim(CAST(Code AS VARCHAR))) AS Classification,
                MAX(
                    CASE
                        WHEN upper(CAST(Language AS VARCHAR)) = 'FR'
                        THEN Description
                    END
                ) AS DescriptionFR,
                MAX(
                    CASE
                        WHEN upper(CAST(Language AS VARCHAR)) = 'NL'
                        THEN Description
                    END
                ) AS DescriptionNL
            FROM {CODE_TABLE}
            WHERE lower(CAST(Category AS VARCHAR)) = 'classification'
            GROUP BY upper(trim(CAST(Code AS VARCHAR)))
        )
        SELECT
            available_classifications.Classification,
            descriptions.DescriptionFR,
            descriptions.DescriptionNL
        FROM available_classifications
        LEFT JOIN descriptions
            ON descriptions.Classification =
               available_classifications.Classification
        ORDER BY available_classifications.Classification
        """
    ).fetchall()

    return [
        {
            "label": build_label(
                str(classification).strip().upper(),
                (description_fr, description_nl),
            ),
            "value": str(classification).strip().upper(),
        }
        for classification, description_fr, description_nl in rows
    ]


@lru_cache(maxsize=8)
def load_nace_descriptions(nace_version: str) -> dict[str, str]:
    """Code -> description, loaded once per NACE version and kept in RAM."""
    rows = get_connection().execute(
        f"""
        SELECT
            trim(CAST(Code AS VARCHAR)) AS NaceCode,
            MAX(
                CASE
                    WHEN upper(CAST(Language AS VARCHAR)) = 'FR'
                    THEN Description
                END
            ) AS DescriptionFR,
            MAX(
                CASE
                    WHEN upper(CAST(Language AS VARCHAR)) = 'NL'
                    THEN Description
                END
            ) AS DescriptionNL
        FROM {CODE_TABLE}
        WHERE lower(CAST(Category AS VARCHAR)) = lower(?)
        GROUP BY trim(CAST(Code AS VARCHAR))
        """,
        [f"Nace{nace_version}"],
    ).fetchall()

    descriptions: dict[str, str] = {}

    for nace_code, description_fr, description_nl in rows:
        parts = [
            str(description).strip()
            for description in (description_fr, description_nl)
            if description is not None and str(description).strip()
        ]

        if parts:
            descriptions[str(nace_code).strip()] = " / ".join(parts)

    return descriptions


# ---------------------------------------------------------------------------
# Filtered queries
# ---------------------------------------------------------------------------
def build_where_clause(
    alias: str,
    nace_version: str,
    activity_group: str,
    classifications: tuple[str, ...],
    nace_code: str | None = None,
) -> tuple[str, list[str]]:
    placeholders = ", ".join("?" for _ in classifications)

    conditions = [
        f"{alias}.NaceVersion = ?",
        f"{alias}.Classification IN ({placeholders})",
    ]
    parameters: list[str] = [nace_version, *classifications]

    if activity_group != ALL_VALUE:
        conditions.append(f"{alias}.ActivityGroup = ?")
        parameters.append(activity_group)

    if nace_code is not None and nace_code != ALL_VALUE:
        conditions.append(f"{alias}.NaceCode = ?")
        parameters.append(nace_code)

    return " AND ".join(conditions), parameters


@lru_cache(maxsize=512)
def load_nace_code_options(
    nace_version: str,
    activity_group: str,
    classifications: tuple[str, ...],
) -> list[dict[str, str]]:
    classifications = normalise_classifications(classifications)

    if not classifications:
        return []

    connection = get_connection()

    if len(classifications) == 1:
        # Pre-aggregated path: a handful of index lookups, no scan.
        rows = connection.execute(
            f"""
            SELECT NaceCode, CompanyCount
            FROM {ENTERPRISE_NACE_COUNT_TABLE}
            WHERE NaceVersion = ?
              AND Classification = ?
              AND ActivityGroup = ?
              AND CompanyCount > 0
            ORDER BY NaceCode
            """,
            [nace_version, classifications[0], activity_group],
        ).fetchall()
    else:
        where_clause, parameters = build_where_clause(
            alias="filters",
            nace_version=nace_version,
            activity_group=activity_group,
            classifications=classifications,
        )

        rows = connection.execute(
            f"""
            WITH selected AS
            (
                SELECT DISTINCT
                    filters.EnterpriseNumber,
                    filters.NaceCode
                FROM {ENTERPRISE_FILTER_TABLE} AS filters
                WHERE {where_clause}
            )
            SELECT
                NaceCode,
                COUNT(*) AS CompanyCount
            FROM selected
            GROUP BY NaceCode

            UNION ALL

            SELECT
                '{ALL_VALUE}' AS NaceCode,
                COUNT(DISTINCT EnterpriseNumber) AS CompanyCount
            FROM selected

            ORDER BY NaceCode
            """,
            parameters,
        ).fetchall()

    descriptions = load_nace_descriptions(nace_version)

    all_option: list[dict[str, str]] = []
    options: list[dict[str, str]] = []

    for nace_code, company_count in rows:
        nace_code = str(nace_code).strip()

        if not company_count:
            continue

        if nace_code == ALL_VALUE:
            all_option = [
                {
                    "label": (
                        f"ALL NACE codes ({format_count(company_count)})"
                    ),
                    "value": ALL_VALUE,
                }
            ]
            continue

        label = f"{nace_code} ({format_count(company_count)})"
        description = descriptions.get(nace_code)

        if description:
            label = f"{label} - {description}"

        options.append({"label": label, "value": nace_code})

    return all_option + options


@lru_cache(maxsize=2048)
def load_company_count(
    nace_version: str,
    nace_code: str,
    activity_group: str,
    classifications: tuple[str, ...],
) -> int:
    classifications = normalise_classifications(classifications)

    if not classifications:
        return 0

    connection = get_connection()

    if len(classifications) == 1:
        row = connection.execute(
            f"""
            SELECT CompanyCount
            FROM {ENTERPRISE_NACE_COUNT_TABLE}
            WHERE NaceVersion = ?
              AND Classification = ?
              AND ActivityGroup = ?
              AND NaceCode = ?
            """,
            [nace_version, classifications[0], activity_group, nace_code],
        ).fetchone()

        return int(row[0]) if row else 0

    where_clause, parameters = build_where_clause(
        alias="filters",
        nace_version=nace_version,
        activity_group=activity_group,
        classifications=classifications,
        nace_code=nace_code,
    )

    row = connection.execute(
        f"""
        SELECT COUNT(DISTINCT filters.EnterpriseNumber)
        FROM {ENTERPRISE_FILTER_TABLE} AS filters
        WHERE {where_clause}
        """,
        parameters,
    ).fetchone()

    return int(row[0]) if row else 0


@lru_cache(maxsize=256)
def load_hexbin_points(
    nace_version: str,
    nace_code: str,
    activity_group: str,
    classifications: tuple[str, ...],
) -> pd.DataFrame:
    """One row per distinct coordinate, weighted by its company count.

    This is the main win: plotly rasterises a few tens of thousands of
    weighted points instead of millions of raw rows.
    """
    classifications = normalise_classifications(classifications)

    if not classifications:
        return pd.DataFrame(
            columns=["longitude", "latitude", "company_count"]
        )

    where_clause, parameters = build_where_clause(
        alias="points",
        nace_version=nace_version,
        activity_group=activity_group,
        classifications=classifications,
        nace_code=nace_code,
    )

    return get_connection().execute(
        f"""
        SELECT
            points.longitude,
            points.latitude,
            COUNT(DISTINCT points.EnterpriseNumber) AS company_count
        FROM {ENTERPRISE_MAP_TABLE} AS points
        WHERE {where_clause}
        GROUP BY 1, 2
        """,
        parameters,
    ).df()


# ---------------------------------------------------------------------------
# Extent / hexagon size / zoom helpers
# ---------------------------------------------------------------------------
def compute_padded_bounds(
    dataframe: pd.DataFrame,
) -> tuple[float, float, float, float]:
    """Bounding box of the points, never smaller than the minimum span."""
    lon_min = float(dataframe["longitude"].min())
    lon_max = float(dataframe["longitude"].max())
    lat_min = float(dataframe["latitude"].min())
    lat_max = float(dataframe["latitude"].max())

    lon_center = (lon_min + lon_max) / 2.0
    lat_center = (lat_min + lat_max) / 2.0

    lon_span = max(
        (lon_max - lon_min) * (1.0 + 2.0 * BOUNDS_PADDING_RATIO),
        MIN_LON_SPAN_DEGREES,
    )
    lat_span = max(
        (lat_max - lat_min) * (1.0 + 2.0 * BOUNDS_PADDING_RATIO),
        MIN_LAT_SPAN_DEGREES,
    )

    return (
        lon_center - lon_span / 2.0,
        lon_center + lon_span / 2.0,
        lat_center - lat_span / 2.0,
        lat_center + lat_span / 2.0,
    )


def add_extent_anchors(
    dataframe: pd.DataFrame,
    bounds: tuple[float, float, float, float],
) -> pd.DataFrame:
    """Add four zero-weight corner points to force a minimum extent.

    They are aggregated with sum, so their bins total 0 and are dropped by
    min_count=1: they only widen the bounding box used to size the hexagons.
    """
    lon_min, lon_max, lat_min, lat_max = bounds

    anchors = pd.DataFrame(
        {
            "longitude": [lon_min, lon_min, lon_max, lon_max],
            "latitude": [lat_min, lat_max, lat_min, lat_max],
            "company_count": [0.0, 0.0, 0.0, 0.0],
        }
    )

    return pd.concat([dataframe, anchors], ignore_index=True)


def max_hex_width_degrees(latitude: float) -> float:
    """MAX_HEX_WIDTH_METERS converted to degrees of longitude."""
    meters_per_degree_longitude = max(
        METERS_PER_DEGREE_LATITUDE * math.cos(math.radians(latitude)),
        1.0,
    )

    return MAX_HEX_WIDTH_METERS / meters_per_degree_longitude


def compute_hexagon_count(
    dataframe,
    bounds: tuple[float, float, float, float],
    hex_resolution: int,
) -> int:
    """nx_hexagon large enough that no hexagon exceeds the max width.

    ff.create_hexbin_map splits the longitude span into nx_hexagon columns,
    so hexagon width = lon_span / nx_hexagon. Bounding the physical width
    therefore means raising nx_hexagon, never lowering it: the slider can
    only make hexagons smaller than the cap, never bigger.
    """
    return min(max(MIN_HEXAGON_COUNT, hex_resolution), len(dataframe), MAX_HEXAGON_COUNT)


def compute_zoom(bounds: tuple[float, float, float, float]) -> float:
    """Web-mercator zoom that fits the bounding box, clamped to sane values."""
    lon_min, lon_max, lat_min, lat_max = bounds

    lon_span = max(lon_max - lon_min, 1e-6)
    lat_span = max(lat_max - lat_min, 1e-6)

    zoom_lon = math.log2(360.0 / lon_span)
    zoom_lat = math.log2(180.0 / lat_span)

    return max(MIN_ZOOM, min(MAX_ZOOM, min(zoom_lon, zoom_lat) - 0.5))


def create_empty_figure():
    figure = px.scatter_map(
        lat=[],
        lon=[],
        center=BELGIUM_CENTER,
        zoom=DEFAULT_ZOOM,
    )
    figure.update_layout(
        map_style="carto-positron",
        margin={"t": 0, "b": 0, "l": 0, "r": 0},
        uirevision="enterprise-map",
    )
    return figure


@lru_cache(maxsize=128)
def build_hexbin_figure(
    nace_version: str,
    nace_code: str,
    activity_group: str,
    classifications: tuple[str, ...],
    hex_resolution: int,
):
    dataframe = load_hexbin_points(
        nace_version=nace_version,
        nace_code=nace_code,
        activity_group=activity_group,
        classifications=classifications,
    )

    if dataframe.empty:
        return create_empty_figure()

    bounds = compute_padded_bounds(dataframe)
    lon_min, lon_max, lat_min, lat_max = bounds

    if len(dataframe) <= 5:
        figure = px.scatter_map(
            dataframe,
            lat="latitude",
            lon="longitude",
            size="company_count",
            color="company_count",
        )
    else:
        hexagon_count = compute_hexagon_count(dataframe, bounds, hex_resolution)

        figure = ff.create_hexbin_map(
            data_frame=dataframe,
            lat="latitude",
            lon="longitude",
            color="company_count",
            agg_func=np.sum,
            nx_hexagon=hexagon_count,
            opacity=0.35,
            min_count=1,
            color_continuous_scale="Viridis",
            labels={"color": "Company count"},
        )

    figure.update_layout(
        map_style="carto-positron",
        map_center={
            "lat": (lat_min + lat_max) / 2.0,
            "lon": (lon_min + lon_max) / 2.0,
        },
        map_zoom=compute_zoom(bounds),
        margin={"t": 0, "b": 0, "l": 0, "r": 0},
        uirevision="enterprise-map",
    )

    return figure


# ---------------------------------------------------------------------------
# Start-up defaults
# ---------------------------------------------------------------------------
NACE_VERSION_OPTIONS = load_nace_version_options()
ACTIVITY_GROUP_OPTIONS = load_activity_group_options()
CLASSIFICATION_OPTIONS = load_classification_options()

available_nace_versions = {
    option["value"] for option in NACE_VERSION_OPTIONS
}
if DEFAULT_NACE_VERSION not in available_nace_versions:
    if NACE_VERSION_OPTIONS:
        DEFAULT_NACE_VERSION = NACE_VERSION_OPTIONS[-1]["value"]

available_activity_groups = {
    option["value"] for option in ACTIVITY_GROUP_OPTIONS
}
if DEFAULT_ACTIVITY_GROUP not in available_activity_groups:
    DEFAULT_ACTIVITY_GROUP = ALL_VALUE

available_classifications = {
    option["value"] for option in CLASSIFICATION_OPTIONS
}
DEFAULT_CLASSIFICATIONS = tuple(
    classification
    for classification in DEFAULT_CLASSIFICATIONS
    if classification in available_classifications
)
if not DEFAULT_CLASSIFICATIONS and CLASSIFICATION_OPTIONS:
    DEFAULT_CLASSIFICATIONS = (CLASSIFICATION_OPTIONS[0]["value"],)

DEFAULT_NACE_OPTIONS = load_nace_code_options(
    nace_version=DEFAULT_NACE_VERSION,
    activity_group=DEFAULT_ACTIVITY_GROUP,
    classifications=DEFAULT_CLASSIFICATIONS,
)


app = Dash(
    __name__,
    url_base_pathname=URL_BASE_PATHNAME,
)
app.title = "Brussels Enterprises HEXBIN"

server = app.server

app.layout = dmc.MantineProvider(
    html.Div(
        [
            html.H2(
                "Brussels Enterprises HEXBIN",
                style={
                    "marginTop": "0",
                    "marginBottom": "24px",
                },
            ),
            html.Div(
                [
                    html.Div(
                        [
                            html.Label(
                                "NACE version",
                                style={
                                    "display": "block",
                                    "fontWeight": "bold",
                                    "marginBottom": "10px",
                                },
                            ),
                            dcc.RadioItems(
                                id="nace_version",
                                options=NACE_VERSION_OPTIONS,
                                value=DEFAULT_NACE_VERSION,
                                inline=True,
                                labelStyle={"marginRight": "20px"},
                            ),
                        ],
                        style={"flex": "1", "minWidth": "340px"},
                    ),
                    html.Div(
                        [
                            html.Label(
                                "NACE code",
                                style={
                                    "display": "block",
                                    "fontWeight": "bold",
                                    "marginBottom": "10px",
                                },
                            ),
                            dcc.Dropdown(
                                id="nace_code",
                                options=DEFAULT_NACE_OPTIONS,
                                value=DEFAULT_NACE_CODE,
                                searchable=True,
                                clearable=False,
                                multi=False,
                                optionHeight=40,
                                maxHeight=400,
                            ),
                        ],
                        style={"flex": "2", "minWidth": "420px"},
                    ),
                ],
                style={
                    "display": "flex",
                    "gap": "20px",
                    "flexWrap": "wrap",
                    "alignItems": "end",
                    "marginBottom": "24px",
                },
            ),
            html.Div(
                [
                    html.Div(
                        [
                            html.Label(
                                "Activity Group",
                                style={
                                    "display": "block",
                                    "fontWeight": "bold",
                                    "marginBottom": "10px",
                                },
                            ),
                            dcc.RadioItems(
                                id="activity_group",
                                options=ACTIVITY_GROUP_OPTIONS,
                                value=DEFAULT_ACTIVITY_GROUP,
                                inline=False,
                                labelStyle={
                                    "display": "block",
                                    "marginBottom": "8px",
                                },
                            ),
                        ],
                        style={"flex": "2", "minWidth": "420px"},
                    ),
                    html.Div(
                        [
                            html.Label(
                                "Classifications",
                                style={
                                    "display": "block",
                                    "fontWeight": "bold",
                                    "marginBottom": "10px",
                                },
                            ),
                            dmc.MultiSelect(
                                id="classifications",
                                data=CLASSIFICATION_OPTIONS,
                                value=list(DEFAULT_CLASSIFICATIONS),
                                searchable=True,
                                clearable=False,
                                hidePickedOptions=False,
                                checkIconPosition="right",
                                placeholder=(
                                    "Select one or more classifications"
                                ),
                                nothingFoundMessage="No classification found",
                                maxDropdownHeight=320,
                                comboboxProps={"withinPortal": True},
                                styles={
                                    "input": {
                                        "minHeight": "38px",
                                    },
                                },
                            ),
                        ],
                        style={"flex": "1", "minWidth": "300px"},
                    ),
                ],
                style={
                    "display": "flex",
                    "gap": "20px",
                    "flexWrap": "wrap",
                    "marginBottom": "24px",
                },
            ),
            html.Label(
                "Hexagon count",
                style={
                    "display": "block",
                    "fontWeight": "bold",
                    "marginBottom": "12px",
                },
            ),
            dcc.Slider(
                id="hex_resolution",
                min=MIN_HEXAGON_COUNT,
                max=MAX_HEXAGON_COUNT,
                step=5,
                value=DEFAULT_HEX_RESOLUTION,
                updatemode="mouseup",
                marks={
                    10: "10",
                    100: "100",
                    200: "200",
                    300: "300",
                },
            ),
            html.Div(
                id="company_count",
                children="0 companies",
                style={
                    "fontSize": "22px",
                    "fontWeight": "bold",
                    "marginTop": "24px",
                    "marginBottom": "10px",
                },
            ),
            dcc.Loading(
                type="circle",
                delay_show=200,
                children=[
                    dcc.Graph(
                        id="map",
                        figure=create_empty_figure(),
                        config={
                            "displayModeBar": True,
                            "scrollZoom": True,
                        },
                        style={"height": "78vh"},
                    )
                ],
            ),
            html.Div(
                [
                html.P(
                    "Ce site utilise certaines données Open Data mises à disposition par la "
                    "Banque-Carrefour des Entreprises (BCE) du SPF Économie."
                ),
                html.P(
                    "Les informations affichées sont exclusivement présentées sous forme "
                    "agrégée à des fins d'analyse et de visualisation géographique. "
                    "Aucune donnée individuelle n'est mise à disposition en téléchargement "
                    "via ce site."
                ),
                html.P(
                    "Les données de la BCE sont réutilisées conformément aux conditions de "
                    "la licence Open Data de la BCE. La source des données est la "
                    "Banque-Carrefour des Entreprises (BCE) et leur date de mise à jour "
                    "est indiquée lorsque cela est pertinent."
                ),
                html.P(
                    "Malgré le soin apporté au traitement et à la représentation des données, "
                    "l'éditeur du site ne garantit ni leur exactitude, ni leur exhaustivité, "
                    "ni leur actualité. Les données peuvent être modifiées par le SPF "
                    "Économie sans préavis."
                ),
                html.P(
                    "Le SPF Économie et la Banque-Carrefour des Entreprises ne sauraient être "
                    "tenus responsables de l'utilisation faite des données ou des analyses "
                    "présentées sur ce site."
                ),
                html.P(
                    [
                        html.Strong(
                            "Source : Banque-Carrefour des Entreprises (BCE) - SPF Économie."
                        )
                    ]
                ),
            ]),
        ],
        style={
            "padding": "20px",
            "fontFamily": "Arial, Helvetica, sans-serif",
        },
    )
)


@app.callback(
    Output("nace_code", "options"),
    Output("nace_code", "value"),
    Input("nace_version", "value"),
    Input("activity_group", "value"),
    Input("classifications", "value"),
    State("nace_code", "value"),
)
def update_nace_code_options(
    nace_version: str,
    activity_group: str,
    classifications: list[str] | None,
    current_nace_code: str | None,
):
    nace_version = nace_version or DEFAULT_NACE_VERSION
    activity_group = activity_group or DEFAULT_ACTIVITY_GROUP
    selected_classifications = normalise_classifications(classifications)

    options = load_nace_code_options(
        nace_version=nace_version,
        activity_group=activity_group,
        classifications=selected_classifications,
    )

    available_codes = {option["value"] for option in options}

    if current_nace_code in available_codes:
        selected_nace_code = current_nace_code
    elif ALL_VALUE in available_codes:
        selected_nace_code = ALL_VALUE
    elif options:
        selected_nace_code = options[0]["value"]
    else:
        selected_nace_code = None

    return options, selected_nace_code


@app.callback(
    Output("map", "figure"),
    Output("company_count", "children"),
    Input("nace_version", "value"),
    Input("nace_code", "value"),
    Input("activity_group", "value"),
    Input("classifications", "value"),
    Input("hex_resolution", "value"),
)
def update_map(
    nace_version: str,
    nace_code: str | None,
    activity_group: str,
    classifications: list[str] | None,
    hex_resolution: int,
):
    nace_version = nace_version or DEFAULT_NACE_VERSION
    nace_code = nace_code or ALL_VALUE
    activity_group = activity_group or DEFAULT_ACTIVITY_GROUP
    selected_classifications = normalise_classifications(classifications)
    hex_resolution = int(hex_resolution or DEFAULT_HEX_RESOLUTION)

    if not selected_classifications:
        return create_empty_figure(), "0 companies"

    company_count = load_company_count(
        nace_version=nace_version,
        nace_code=nace_code,
        activity_group=activity_group,
        classifications=selected_classifications,
    )

    figure = build_hexbin_figure(
        nace_version=nace_version,
        nace_code=nace_code,
        activity_group=activity_group,
        classifications=selected_classifications,
        hex_resolution=hex_resolution,
    )

    return figure, f"{format_count(company_count)} companies"


if __name__ == "__main__":
    app.run(
        debug=False,
        host="0.0.0.0",
        port=8050,
        threaded=True,
    )
