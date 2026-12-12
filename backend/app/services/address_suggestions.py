"""Address suggestions: UrbIS geocoding first, local (database) fuzzy search as fallback."""
import logging
import re
from collections.abc import Iterable

from geoalchemy2.shape import to_shape
from shapely.geometry import Point, mapping
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import LAMBERT_08_SRID
from app.core.models import Address
from app.enums.language import Language
from app.parsers.address import parse_address, resolve
from app.schemas import requests, responses
from app.services.urbis_geocoding import UrbisAddress, UrbisGeocoder, UrbisGeocodingError
from app.utils import transform_geometry

log = logging.getLogger(__name__)

_LEADING_INT = re.compile(r'\d+')


def _languages(language: Language) -> tuple[str, ...]:
    return ('nl', 'fr') if language == Language.NL else ('fr', 'nl')


def _police_sort_key(police_number: str) -> tuple[int, str]:
    match = _LEADING_INT.search(police_number or '')
    return (int(match.group()) if match else 1 << 30, police_number or '')


def _label(street: str | None, number: str, postal_code: int | None, municipality: str | None) -> str:
    locality = ' '.join(str(p) for p in (postal_code, municipality) if p)
    return f"{street or '?'} {number}" + (f", {locality}" if locality else '')


def _point(x: float, y: float, source_srid: int, destination_srid: int) -> responses.Point:
    return responses.Point.model_validate(mapping(transform_geometry(Point(x, y), source_srid, destination_srid)))


async def suggest(
    db: AsyncSession, geocoder: UrbisGeocoder | None, request: requests.SuggestAddress,
) -> responses.AddressSuggestions:
    parsed = parse_address(request.free_text)
    if geocoder is not None and parsed['street_raw'] and parsed['number']:
        try:
            suggestions = await _from_urbis(geocoder, parsed, request)
            if suggestions:
                return responses.AddressSuggestions(source='urbis', suggestions=suggestions)
        except UrbisGeocodingError as e:
            log.warning('UrbIS geocoding unavailable, falling back to local search: %s', e)
    return responses.AddressSuggestions(source='local', suggestions=await _from_local(db, request))


# ---------------------------------------------------------------- UrbIS

async def _from_urbis(geocoder: UrbisGeocoder, parsed: dict[str, str | None], request: requests.SuggestAddress) -> list[responses.AddressSuggestion]:
    postal_code = int(parsed['postal_code']) if parsed['postal_code'] else None
    found: list[UrbisAddress] = []
    for language in _languages(request.language):
        found = await geocoder.search_with_boxes(
            street_name=parsed['street_raw'], police_number=parsed['number'],
            language=language, postal_code=postal_code,
        )
        if found:
            break

    # One suggestion per house number: merge box addresses and boxes looked up on the parent.
    groups: dict[tuple, list[UrbisAddress]] = {}
    for a in found:
        key = (a.street_name_french or a.street_name_dutch, a.police_number, a.municipality_name_french)
        groups.setdefault(key, []).append(a)

    suggestions = []
    for addresses in groups.values():
        anchor = next((a for a in addresses if not a.box_number), addresses[0])
        boxes = {b for a in addresses for b in a.box_numbers} | {a.box_number for a in addresses if a.box_number}
        suggestions.append(responses.AddressSuggestion(
            source='urbis',
            label=_label(anchor.street_name_french or anchor.street_name_dutch, anchor.police_number,
                         postal_code, anchor.municipality_name_french or anchor.municipality_name_dutch),
            street_name_french=anchor.street_name_french,
            street_name_dutch=anchor.street_name_dutch,
            police_number=anchor.police_number,
            postal_code=postal_code,
            municipality_name_french=anchor.municipality_name_french,
            municipality_name_dutch=anchor.municipality_name_dutch,
            box_numbers=sorted(boxes, key=_police_sort_key),
            point=_point(anchor.x, anchor.y, anchor.srid, request.destination_srid),
        ))
    suggestions.sort(key=lambda s: _police_sort_key(s.police_number))
    return suggestions[:request.top_k]


# ---------------------------------------------------------------- Local fallback

async def _from_local(db: AsyncSession, request: requests.SuggestAddress) -> list[responses.AddressSuggestion]:
    resolved = await resolve(db, request)
    candidates = resolved.building or resolved.similar
    if not candidates:
        return []

    points = await _l08_points(db, (c.address_id for c in candidates))
    groups: dict[tuple, list[responses.AddressResult]] = {}
    for c in candidates:
        groups.setdefault((c.street_name_french, c.police_number, c.postal_code), []).append(c)

    suggestions = []
    for (street, number, postal_code), addresses in groups.items():
        point = next((points[a.address_id] for a in addresses if a.address_id in points), None)
        if point is None:
            continue
        first = addresses[0]
        suggestions.append(responses.AddressSuggestion(
            source='local',
            label=_label(street or first.street_name_dutch, number, postal_code, first.municipality_name_french),
            street_name_french=street,
            street_name_dutch=first.street_name_dutch,
            police_number=number,
            postal_code=postal_code,
            municipality_name_french=first.municipality_name_french,
            municipality_name_dutch=first.municipality_name_dutch,
            box_numbers=sorted({a.box_number for a in addresses if a.box_number}, key=_police_sort_key),
            building_id=first.building_id,
            point=_point(point.x, point.y, LAMBERT_08_SRID, request.destination_srid),
        ))
    suggestions.sort(key=lambda s: _police_sort_key(s.police_number))
    return suggestions[:request.top_k]


async def _l08_points(db: AsyncSession, address_ids: Iterable[int]) -> dict[int, Point]:
    ids = list(set(address_ids))
    rows = await db.execute(select(Address.address_id, Address.l08).where(Address.address_id.in_(ids)))
    return {address_id: to_shape(l08) for address_id, l08 in rows if l08 is not None}
