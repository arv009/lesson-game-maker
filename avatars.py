"""Profile characters: original game-style heroes drawn as SVG (no image files, works offline).

Each hero has a class, a rarity frame and a level needed to unlock it. Teachers can use every hero;
students unlock rarer heroes as they level up.
"""
import base64
from functools import lru_cache

INK = "#1e1b4b"  # outline colour
SKIN = {"light": "#f8d6b8", "tan": "#e3ad7f", "brown": "#bb7e53", "deep": "#8c5a3a"}
HAIR = {"black": "#221a2c", "brown": "#5a3523", "white": "#e5e7eb"}
RARITY = {  # frame colours, background glow
    "Common":    ("#0038A8", "#dbe6fb", "#9db8ee"),
    "Rare":      ("#F9423A", "#ffe1df", "#ffa49e"),
    "Epic":      ("#7c3aed", "#ede4ff", "#c4a8ff"),
    "Legendary": ("#d97706", "#fff4cc", "#fcd34d"),
}

# id: (name, class line, rarity, unlock level, skin, hair, hair style, outfit, outfit trim, extra)
HEROES = {
    "arnis":     ("Arnis Warrior", "Strikes wrong answers away", "Common", 1, "tan", "black", "spiky", "#F9423A", "#0038A8", "arnis"),
    "scout":     ("Sari-sari Scout", "Counts every centavo", "Common", 1, "brown", "black", "short", "#0038A8", "#facc15", "cap"),
    "fisher":    ("Fisher Hero", "Catches the right number", "Common", 1, "deep", "black", "short", "#0ea5e9", "#ffffff", "salakot"),
    "mage":      ("Sampaguita Mage", "Casts fraction spells", "Common", 1, "light", "black", "long", "#7c3aed", "#facc15", "flowers"),
    "racer":     ("Jeepney Racer", "Fastest answers in town", "Rare", 2, "tan", "brown", "spiky", "#F9423A", "#facc15", "goggles"),
    "diver":     ("Coral Diver", "Finds answers in the deep", "Rare", 2, "brown", "black", "long", "#06b6d4", "#0038A8", "mask"),
    "ranger":    ("Mayon Ranger", "Calm under pressure", "Rare", 3, "deep", "black", "short", "#ea580c", "#1e293b", "helmet"),
    "tamer":     ("Tarsier Tamer", "Sees every detail", "Rare", 3, "light", "brown", "bun", "#16a34a", "#facc15", "tarsier"),
    "ninja":     ("Bamboo Ninja", "Silent problem solver", "Epic", 4, "tan", "black", "spiky", "#1e293b", "#16a34a", "ninja"),
    "datu":      ("Datu Chief", "Leads the class to victory", "Epic", 5, "brown", "black", "short", "#b91c1c", "#facc15", "putong"),
    "astronaut": ("Star Navigator", "Math beyond the stars", "Epic", 6, "light", "black", "short", "#e2e8f0", "#0038A8", "space"),
    "sun":       ("Sun Guardian", "Master of all eight rays", "Legendary", 8, "tan", "black", "long", "#facc15", "#F9423A", "sun"),
}
CHARACTERS = HEROES  # older name


def _hero(cid: str) -> tuple:
    return HEROES.get(cid or "", HEROES["arnis"])


def _svg(cid: str, locked: bool = False) -> str:
    name, _line, rarity, _lvl, skin, hair, style, outfit, trim, extra = _hero(cid)
    ring, bg, glow = RARITY[rarity]
    s, h = SKIN[skin], HAIR[hair]
    def ow(w=2.6):
        return f'stroke="{INK}" stroke-width="{w}" stroke-linejoin="round"'
    o = ow()
    p = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><title>{name}</title><defs>'
         f'<radialGradient id="g{cid}" cx="50%" cy="40%" r="60%"><stop offset="0" stop-color="#fff"/>'
         f'<stop offset=".55" stop-color="{bg}"/><stop offset="1" stop-color="{glow}"/></radialGradient>'
         f'<clipPath id="c{cid}"><circle cx="60" cy="60" r="52"/></clipPath></defs>',
         f'<circle cx="60" cy="60" r="57" fill="{ring}"/><circle cx="60" cy="60" r="52" fill="url(#g{cid})"/>',
         f'<g clip-path="url(#c{cid})">']
    # sparkles in the background
    for x, y, r in ((22, 30, 3), (98, 26, 2.5), (100, 70, 2), (18, 74, 2)):
        p.append(f'<path d="M{x} {y-r*2} L{x+r*.6} {y-r*.6} L{x+r*2} {y} L{x+r*.6} {y+r*.6} L{x} {y+r*2} '
                 f'L{x-r*.6} {y+r*.6} L{x-r*2} {y} L{x-r*.6} {y-r*.6} Z" fill="#fff" opacity=".9"/>')
    if extra == "sun":  # rays behind the hero
        p.append("".join(f'<path d="M60 44 L{60 + 50 * c:.1f} {44 + 50 * d:.1f} L{60 + 50 * c2:.1f} {44 + 50 * d2:.1f} Z" '
                         f'fill="#fde047" opacity=".7"/>' for c, d, c2, d2 in
                         ((1, 0, .92, .38), (.71, .71, .38, .92), (0, 1, -.38, .92), (-.71, .71, -.92, .38),
                          (-1, 0, -.92, -.38), (-.71, -.71, -.38, -.92), (0, -1, .38, -.92), (.71, -.71, .92, -.38))))
    # hair behind the head
    if style == "long":
        p.append(f'<path d="M30 50 Q28 18 60 17 Q92 18 90 50 L93 98 L27 98 Z" fill="{h}" {o}/>')
    if style == "bun":
        p.append(f'<circle cx="60" cy="13" r="9" fill="{h}" {o}/>')
    # body
    p.append(f'<path d="M24 122 Q26 88 60 86 Q94 88 96 122 Z" fill="{outfit}" {o}/>')
    p.append(f'<path d="M48 88 L60 102 L72 88" fill="none" stroke="{trim}" stroke-width="5" stroke-linecap="round"/>')
    if extra == "arnis":  # two crossed sticks
        p.append(f'<g {ow(2.2)}><rect x="80" y="62" width="7" height="48" rx="3" fill="#a16207" transform="rotate(25 83 86)"/>'
                 f'<rect x="33" y="62" width="7" height="48" rx="3" fill="#a16207" transform="rotate(-25 36 86)"/></g>')
    if extra == "tarsier":  # little tarsier friend on the shoulder
        p.append(f'<g {ow(2)}><circle cx="90" cy="84" r="11" fill="#c8a07a"/>'
                 f'<circle cx="86" cy="83" r="4.5" fill="#fff"/><circle cx="94" cy="83" r="4.5" fill="#fff"/></g>'
                 f'<circle cx="86" cy="83" r="2.4" fill="{INK}"/><circle cx="94" cy="83" r="2.4" fill="{INK}"/>')
    # head (big, chibi)
    p.append(f'<ellipse cx="60" cy="54" rx="27" ry="28" fill="{s}" {o}/>')
    # hair on top
    if style == "spiky":
        p.append(f'<path d="M32 52 L30 34 L40 38 L42 22 L52 32 L60 16 L68 32 L78 22 L80 38 L90 34 L88 52 '
                 f'Q76 38 60 40 Q44 38 32 52 Z" fill="{h}" {o}/>')
    elif style in ("short", "long", "bun"):
        p.append(f'<path d="M33 52 Q30 24 60 24 Q90 24 87 52 Q78 36 60 37 Q42 36 33 52 Z" fill="{h}" {o}/>')
    # eyes: big and shiny
    for x in (49, 71):
        p.append(f'<ellipse cx="{x}" cy="57" rx="5" ry="6.4" fill="{INK}"/>'
                 f'<circle cx="{x + 1.6}" cy="54.6" r="2" fill="#fff"/><circle cx="{x - 1.4}" cy="59.6" r=".9" fill="#fff"/>')
    p.append(f'<circle cx="42" cy="66" r="4" fill="#F9423A" opacity=".22"/><circle cx="78" cy="66" r="4" fill="#F9423A" opacity=".22"/>')
    if extra != "ninja":
        p.append(f'<path d="M53 68 Q60 75 67 68" fill="#fff" stroke="{INK}" stroke-width="2.4" stroke-linecap="round"/>')
    # gear
    if extra == "cap":
        p.append(f'<path d="M34 40 Q36 22 60 22 Q84 22 86 40 Z" fill="{outfit}" {o}/>'
                 f'<path d="M80 39 L102 43 L82 46 Z" fill="{trim}" {o}/><circle cx="60" cy="24" r="3" fill="{trim}"/>')
    if extra == "salakot":
        p.append(f'<path d="M20 40 L60 10 L100 40 Q60 33 20 40 Z" fill="#d6b07a" {o}/>'
                 f'<path d="M60 12 L60 36 M40 26 L48 37 M80 26 L72 37" stroke="#8b6b3d" stroke-width="1.5"/>')
    if extra == "flowers":
        p.append("".join(f'<circle cx="{x}" cy="{y}" r="5" fill="#fff" stroke="{INK}" stroke-width="1.6"/>'
                         f'<circle cx="{x}" cy="{y}" r="1.8" fill="#facc15"/>' for x, y in ((38, 32), (48, 25), (60, 23), (72, 25), (82, 32))))
        p.append(f'<path d="M98 72 L102 62 L106 72 L96 66 L108 66 Z" fill="#facc15" {ow(1.6)}/>')
    if extra == "goggles":
        p.append(f'<path d="M33 42 Q60 34 87 42" stroke="{INK}" stroke-width="4" fill="none"/>'
                 f'<g {o}><circle cx="49" cy="40" r="8" fill="#7dd3fc"/><circle cx="71" cy="40" r="8" fill="#7dd3fc"/></g>'
                 f'<circle cx="46" cy="37" r="2.5" fill="#fff"/><circle cx="68" cy="37" r="2.5" fill="#fff"/>')
    if extra == "mask":
        p.append(f'<rect x="38" y="46" width="44" height="20" rx="9" fill="#a5f3fc" opacity=".55" {o}/>'
                 f'<path d="M86 50 L92 50 L92 30" fill="none" stroke="{trim}" stroke-width="4" stroke-linecap="round"/>')
    if extra == "helmet":
        p.append(f'<path d="M31 46 Q30 18 60 18 Q90 18 89 46 Z" fill="#F9423A" {o}/>'
                 f'<rect x="54" y="20" width="12" height="12" rx="2" fill="#facc15" {ow(1.6)}/>')
    if extra == "ninja":
        p.append(f'<path d="M34 62 Q60 58 86 62 L84 76 Q60 86 36 76 Z" fill="#1e293b" {o}/>'
                 f'<path d="M32 44 Q60 36 88 44 L88 50 Q60 42 32 50 Z" fill="{trim}" {ow(2)}/>'
                 f'<path d="M88 46 L102 40 M88 48 L100 54" stroke="{trim}" stroke-width="4" stroke-linecap="round"/>')
    if extra == "putong":
        p.append(f'<path d="M32 42 Q60 28 88 42 L88 34 Q60 20 32 34 Z" fill="{outfit}" {o}/>'
                 f'<path d="M84 34 Q96 14 90 4 Q86 18 78 30 Z" fill="#facc15" {ow(2)}/>'
                 f'<circle cx="60" cy="31" r="4" fill="#facc15" {ow(1.6)}/>')
    if extra == "space":
        p.append(f'<circle cx="60" cy="54" r="38" fill="#bfdbfe" opacity=".28" stroke="#f8fafc" stroke-width="5"/>'
                 f'<circle cx="60" cy="54" r="38" fill="none" stroke="{INK}" stroke-width="2.6"/>'
                 f'<path d="M40 30 Q48 22 58 21" stroke="#fff" stroke-width="4" fill="none" stroke-linecap="round"/>'
                 f'<rect x="50" y="100" width="20" height="8" rx="2" fill="#F9423A" {ow(1.6)}/>')
    if extra == "sun":
        p.append(f'<path d="M36 36 L44 22 L52 32 L60 16 L68 32 L76 22 L84 36 Z" fill="#facc15" {o}/>'
                 f'<circle cx="60" cy="27" r="3.5" fill="#F9423A"/>')
    p.append("</g>")
    if locked:
        p.append(f'<circle cx="60" cy="60" r="52" fill="#0f172a" opacity=".62"/>'
                 f'<rect x="47" y="58" width="26" height="20" rx="4" fill="#e5e7eb" {o}/>'
                 f'<path d="M51 58 L51 51 Q51 42 60 42 Q69 42 69 51 L69 58" fill="none" stroke="#e5e7eb" stroke-width="5"/>'
                 f'<path d="M51 58 L51 51 Q51 42 60 42 Q69 42 69 51 L69 58" fill="none" stroke="{INK}" stroke-width="1.6"/>')
    p.append("</svg>")
    return "".join(p)


@lru_cache(maxsize=None)
def uri(cid: str | None, locked: bool = False) -> str:
    """A data URI usable in <img src> or st.image."""
    return "data:image/svg+xml;base64," + base64.b64encode(_svg(cid or "arnis", locked).encode()).decode()


def name(cid: str | None) -> str:
    return _hero(cid)[0]


label = name


def info(cid: str | None) -> dict:
    n, line, rarity, lvl, *_ = _hero(cid)
    return {"name": n, "line": line, "rarity": rarity, "level": lvl, "color": RARITY[rarity][0]}


def img(cid: str | None, size: int = 40, cls: str = "av") -> str:
    return f'<img class="{cls}" src="{uri(cid)}" width="{size}" height="{size}" alt="{name(cid)}">'


def default_for(user_id: str) -> str:
    """Until someone chooses, give them a steady Common hero."""
    commons = [k for k, v in HEROES.items() if v[3] == 1]
    return commons[sum(map(ord, user_id or "x")) % len(commons)]


def pick(user: dict) -> str:
    a = user.get("avatar") or ""
    return a if a in HEROES else default_for(user.get("id") or user.get("student_id") or "")
