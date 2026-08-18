"""Immutable catalog entities: authored content the user collects."""

from dataclasses import dataclass


@dataclass(frozen=True)
class Collection:
    id: str
    name: str
    description: str
    cover_image: str | None = None
    theme_color: str | None = None


@dataclass(frozen=True)
class Character:
    id: str
    collection_id: str
    name: str
    description: str = ""
    portrait_image: str | None = None
    # Presentation art. World Hub fills these in; the legacy Creator leaves
    # them empty and the convention-named files under assets/portraits/ are
    # used instead.
    tile_image: str | None = None       # 16:9 banner
    full_body_image: str | None = None  # 9:16 full body


@dataclass(frozen=True)
class Sticker:
    id: str
    collection_id: str
    character_id: str
    number: int
    name: str
    rarity: str
    image: str | None = None
    flavor_text: str = ""
    sound: str | None = None  # optional voice line for the flavor text


@dataclass(frozen=True)
class PackPool:
    pool: str
    weight: float = 1.0


@dataclass(frozen=True)
class PackDistribution:
    # Legacy form: pool + value. Custom distributions use pools and
    # rarity_weights instead; both forms remain supported.
    pool: str
    value: str
    quantity: int
    pools: tuple[PackPool, ...] = ()
    rarity_weights: tuple[tuple[str, float], ...] = ()
    include: tuple[str, ...] = ()
    exclude: tuple[str, ...] = ()


@dataclass(frozen=True)
class Pack:
    id: str
    collection_id: str
    name: str
    description: str
    price: int  # minor currency units (cents)
    foil_rate: float
    distribution: tuple[PackDistribution, ...]
    image: str | None = None

    @property
    def sticker_count(self) -> int:
        return sum(d.quantity for d in self.distribution)
