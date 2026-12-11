"""Profile characters: Philippine heroes drawn as friendly game-style SVG (no image files, works offline).

Heroes unlock in the order of history: students start with the early heroes and unlock the heroes
of the Katipunan, the Revolution and World War II as they level up. Teachers can use every hero.
Each hero has a short true fact, so choosing a hero also teaches a bit of Philippine history.
"""
import base64
from functools import lru_cache

INK = "#1e1b4b"  # outline colour
SKIN = {"light": "#f8d6b8", "tan": "#e3ad7f", "brown": "#bb7e53", "deep": "#8c5a3a"}
HAIR = {"black": "#221a2c", "brown": "#5a3523", "gray": "#d1d5db"}
ERAS = {  # frame colour, background, glow
    "Early heroes":   ("#0038A8", "#dbe6fb", "#9db8ee"),
    "Katipunan era":  ("#F9423A", "#ffe1df", "#ffa49e"),
    "Revolution":     ("#7c3aed", "#ede4ff", "#c4a8ff"),
    "World War II":   ("#d97706", "#fff4cc", "#fcd34d"),
}
RARITY = ERAS  # older name

# id: (name, title, era, unlock level, skin, hair colour, hair style, outfit, outfit colour, trim, gear, fact)
HEROES = {
    "lapulapu": ("Lapu-Lapu", "Chief of Mactan", "Early heroes", 1, "deep", "black", "long", "bare", "#8c5a3a", "#b91c1c",
                 ("putong", "kampilan", "tattoo"),
                 "He led the people of Mactan, Cebu, and won the Battle of Mactan in 1521 against Magellan's forces."),
    "kudarat": ("Sultan Kudarat", "Sultan of Maguindanao", "Early heroes", 1, "brown", "black", "short", "royal", "#15803d", "#facc15",
                ("turban", "kris", "mustache"),
                "He kept Maguindanao in Mindanao free from Spanish rule in the 1600s. A province is named after him."),
    "dagohoy": ("Francisco Dagohoy", "Hero of Bohol", "Early heroes", 1, "tan", "black", "short", "farmer", "#a16207", "#F9423A",
                ("bandana", "bolo"),
                "He started the longest revolt in Philippine history, in Bohol. It lasted about 85 years (1744 to 1829)."),
    "gabriela": ("Gabriela Silang", "Leader of the Ilocos revolt", "Early heroes", 1, "tan", "black", "long", "baro", "#f8fafc", "#b91c1c",
                 ("bolo",),
                 "After her husband Diego Silang was killed in 1763, she led the revolt in Ilocos. She was one of the "
                 "first Filipino women to lead a revolt."),
    "sora": ("Melchora Aquino", "Tandang Sora, Mother of the Katipunan", "Katipunan era", 2, "light", "gray", "bun", "baro", "#f8fafc", "#2563eb",
             ("wrinkles", "rice"),
             "At 84 years old she fed, hid and cared for wounded Katipuneros at her home in Balintawak in 1896."),
    "rizal": ("Jose Rizal", "Doctor and writer", "Katipunan era", 2, "light", "black", "side", "suit", "#1f2937", "#ffffff",
              ("mustache", "bowtie", "book"),
              "He wrote the novels Noli Me Tangere and El Filibusterismo, which showed the world how Filipinos suffered "
              "under Spanish rule."),
    "bonifacio": ("Andres Bonifacio", "Father of the Philippine Revolution", "Katipunan era", 3, "tan", "black", "short", "camisa", "#f8fafc", "#dc2626",
                  ("bolo", "flag"),
                  "He founded the Katipunan on July 7, 1892, the secret group that started the fight for freedom."),
    "jacinto": ("Emilio Jacinto", "Brains of the Katipunan", "Katipunan era", 3, "light", "black", "side", "camisa", "#f8fafc", "#1d4ed8",
                ("buri", "scroll"),
                "He joined the Katipunan as a teenager and wrote the Kartilya, its guide to good behavior."),
    "mabini": ("Apolinario Mabini", "Brains of the Revolution", "Revolution", 4, "tan", "black", "side", "suit", "#3f3f46", "#ffffff",
               ("mustache", "quill"),
               "Even though illness left him unable to walk, he became the top adviser of the First Philippine Republic. "
               "He is called the Sublime Paralytic."),
    "makabulos": ("Francisco Makabulos", "Hero of Tarlac", "Revolution", 5, "tan", "black", "short", "uniform", "#1e3a8a", "#facc15",
                  ("mustache", "sword"),
                  "Born in La Paz, Tarlac, he led the revolution in Tarlac and Central Luzon against Spanish rule."),
    "magbanua": ("Teresa Magbanua", "The Visayan Joan of Arc", "Revolution", 6, "brown", "black", "bun", "uniform", "#78350f", "#facc15",
                 ("hat", "sword"),
                 "A schoolteacher from Iloilo, she joined the revolution and led soldiers into battle in Panay."),
    "escoda": ("Josefa Llanes Escoda", "Founder of the Girl Scouts of the Philippines", "World War II", 8, "light", "black", "wavy", "scout", "#15803d", "#facc15",
               ("trefoil",),
               "She founded the Girl Scouts of the Philippines in 1940 and bravely brought food and medicine to "
               "prisoners during World War II."),
}
CHARACTERS = HEROES  # older name
LEGACY = {  # ids of the first hero set, so a hero a student already chose carries over
    "arnis": "lapulapu", "scout": "kudarat", "fisher": "dagohoy", "mage": "gabriela", "racer": "sora", "diver": "rizal",
    "ranger": "bonifacio", "tamer": "jacinto", "ninja": "mabini", "datu": "makabulos", "astronaut": "magbanua", "sun": "escoda",
}


def _id(cid: str | None) -> str:
    cid = LEGACY.get(cid or "", cid or "")
    return cid if cid in HEROES else "lapulapu"


def _svg(cid: str, locked: bool = False) -> str:
    cid = _id(cid)
    name, _title, era, _lvl, skin, hair, style, outfit, color, trim, gear, _fact = HEROES[cid]
    ring, bg, glow = ERAS[era]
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
    # three small stars, as on the Philippine flag
    for x, y, r in ((22, 28, 3), (98, 28, 3), (20, 78, 2.4)):
        p.append(f'<path d="M{x} {y-r*2} L{x+r*.6} {y-r*.6} L{x+r*2} {y} L{x+r*.6} {y+r*.6} L{x} {y+r*2} '
                 f'L{x-r*.6} {y+r*.6} L{x-r*2} {y} L{x-r*.6} {y-r*.6} Z" fill="#facc15" opacity=".85"/>')

    # things behind the hero
    if "kampilan" in gear:  # long sword over the shoulder
        p.append(f'<g {ow(2)}><path d="M92 112 L100 30 Q104 22 106 30 L100 112 Z" fill="#cbd5e1"/>'
                 f'<rect x="90" y="100" width="12" height="16" rx="3" fill="#78350f"/></g>')
    if "flag" in gear:  # red Katipunan flag
        p.append(f'<path d="M96 120 L96 22" stroke="#78350f" stroke-width="3.5"/>'
                 f'<path d="M96 24 L118 28 L96 44 Z" fill="#dc2626" {ow(1.8)}/>'
                 f'<text x="99" y="37" font-family="Georgia,serif" font-size="10" font-weight="700" fill="#fff">K</text>')
    if "sword" in gear:
        p.append(f'<g {ow(2)}><path d="M94 116 L98 48 L101 48 L99 116 Z" fill="#e2e8f0"/>'
                 f'<rect x="91" y="84" width="14" height="4" rx="2" fill="#facc15"/></g>')
    if style == "long":
        p.append(f'<path d="M30 50 Q28 18 60 17 Q92 18 90 50 L93 98 L27 98 Z" fill="{h}" {o}/>')
    if style == "bun":
        p.append(f'<circle cx="60" cy="16" r="10" fill="{h}" {o}/>')

    # body and clothes
    body = s if outfit == "bare" else color
    p.append(f'<path d="M24 122 Q26 88 60 86 Q94 88 96 122 Z" fill="{body}" {o}/>')
    if outfit == "bare":
        p.append(f'<path d="M24 122 Q26 88 60 86 L44 122 Z" fill="{trim}" opacity=".95" {ow(2)}/>')  # cloth sash
        if "tattoo" in gear:
            p.append('<g fill="none" stroke="#1e1b4b" stroke-width="1.8" opacity=".75">'
                     '<path d="M74 96 L80 92 L86 96 L92 92"/><path d="M74 102 L80 98 L86 102 L92 98"/>'
                     '<path d="M76 108 L82 104 L88 108"/></g>')
    elif outfit == "royal":
        p.append(f'<path d="M50 88 L50 122 M70 88 L70 122" stroke="{trim}" stroke-width="5"/>'
                 + "".join(f'<circle cx="60" cy="{y}" r="2.6" fill="{trim}" {ow(1)}/>' for y in (98, 106, 114)))
    elif outfit == "farmer":
        p.append(f'<path d="M48 88 L60 100 L72 88" fill="none" stroke="{trim}" stroke-width="4" stroke-linecap="round"/>')
    elif outfit == "baro":
        p.append(f'<path d="M30 100 Q60 86 90 100 L60 122 Z" fill="{trim}" {ow(2.2)}/>'  # panuelo shawl
                 f'<path d="M36 102 Q60 92 84 102" fill="none" stroke="#fff" stroke-width="1.6" stroke-dasharray="3 3"/>')
    elif outfit == "suit":
        p.append(f'<path d="M50 88 L60 122 L70 88 Z" fill="{trim}" {ow(2)}/>'
                 f'<path d="M50 88 L44 104 L56 108 Z M70 88 L76 104 L64 108 Z" fill="{color}" {ow(2)}/>')
    elif outfit == "camisa":
        p.append(f'<path d="M50 90 L60 98 L70 90 L74 98 L60 104 L46 98 Z" fill="{trim}" {ow(2)}/>'  # neck scarf
                 f'<path d="M56 102 L52 114 L60 108 Z" fill="{trim}" {ow(1.6)}/>')
    elif outfit == "uniform":
        p.append(f'<path d="M48 88 L60 96 L72 88 L72 94 L60 102 L48 94 Z" fill="{trim}" {ow(1.6)}/>'
                 + "".join(f'<circle cx="60" cy="{y}" r="2.4" fill="{trim}" {ow(1)}/>' for y in (106, 114))
                 + f'<path d="M30 98 L42 98 M78 98 L90 98" stroke="{trim}" stroke-width="3"/>')
    elif outfit == "scout":
        p.append(f'<path d="M44 88 L60 112 L76 88 Z" fill="{trim}" {ow(2)}/>'
                 f'<circle cx="60" cy="96" r="3.4" fill="{color}" {ow(1.2)}/>')
    if "bowtie" in gear:
        p.append(f'<path d="M52 89 L60 93 L68 89 L68 97 L60 93 L52 97 Z" fill="#111827" {ow(1.4)}/>')

    # things held in front
    if "bolo" in gear:
        p.append(f'<path d="M28 120 L30 104" stroke="#78350f" stroke-width="6" stroke-linecap="round"/>'
                 f'<path d="M30 104 Q24 84 32 72 Q38 86 34 104 Z" fill="#e2e8f0" {ow(2)}/>')
    if "kris" in gear:
        p.append(f'<path d="M30 118 L32 106" stroke="#facc15" stroke-width="6" stroke-linecap="round"/>'
                 f'<path d="M32 106 Q26 100 32 94 Q38 88 32 82 Q28 78 31 72 L35 72 Q38 80 36 84 Q42 92 36 98 '
                 f'Q34 102 36 106 Z" fill="#cbd5e1" {ow(1.8)}/>')
    if "book" in gear:
        p.append(f'<g {ow(2)}><path d="M28 104 L44 100 L44 118 L28 122 Z" fill="#b91c1c"/>'
                 f'<path d="M44 100 L58 104 L58 122 L44 118 Z" fill="#991b1b"/></g>')
    if "scroll" in gear:
        p.append(f'<g {ow(2)}><rect x="26" y="98" width="24" height="18" rx="3" fill="#fef3c7"/>'
                 f'<circle cx="26" cy="107" r="4" fill="#fde68a"/><circle cx="50" cy="107" r="4" fill="#fde68a"/></g>'
                 f'<path d="M31 104 L45 104 M31 109 L45 109" stroke="#92400e" stroke-width="1.4"/>')
    if "quill" in gear:
        p.append(f'<path d="M30 120 L44 86 Q52 78 50 92 Q46 104 34 118 Z" fill="#f8fafc" {ow(1.8)}/>'
                 f'<path d="M32 118 L46 88" stroke="{INK}" stroke-width="1.2"/>')
    if "rice" in gear:
        p.append(f'<g {ow(2)}><path d="M26 104 L52 104 Q50 118 39 118 Q28 118 26 104 Z" fill="#a16207"/>'
                 f'<path d="M27 104 Q39 94 51 104 Z" fill="#fff"/></g>')
    if "trefoil" in gear:
        p.append(f'<g fill="#facc15" {ow(1.4)}><circle cx="80" cy="102" r="3.4"/><circle cx="76" cy="107" r="3.4"/>'
                 f'<circle cx="84" cy="107" r="3.4"/></g>')

    # head
    p.append(f'<ellipse cx="60" cy="54" rx="27" ry="28" fill="{s}" {o}/>')
    if style in ("short", "long", "bun"):
        p.append(f'<path d="M33 52 Q30 24 60 24 Q90 24 87 52 Q78 36 60 37 Q42 36 33 52 Z" fill="{h}" {o}/>')
    elif style == "side":  # neat side part
        p.append(f'<path d="M33 52 Q30 24 60 24 Q90 24 87 52 Q86 40 76 34 Q60 42 44 34 Q36 40 33 52 Z" fill="{h}" {o}/>'
                 f'<path d="M44 34 Q50 28 58 30" fill="none" stroke="#fff" stroke-width="1.4" opacity=".5"/>')
    elif style == "wavy":  # 1940s waves
        p.append(f'<path d="M31 58 Q26 40 36 30 Q48 20 62 23 Q82 22 88 38 Q92 50 88 60 Q84 50 80 46 Q74 38 66 40 '
                 f'Q58 34 50 40 Q42 38 38 46 Q34 50 31 58 Z" fill="{h}" {o}/>'
                 f'<path d="M30 56 Q26 66 32 72 M90 56 Q94 66 88 72" fill="none" stroke="{h}" stroke-width="7" stroke-linecap="round"/>')
    # eyes, cheeks and smile
    for x in (49, 71):
        p.append(f'<ellipse cx="{x}" cy="57" rx="5" ry="6.4" fill="{INK}"/>'
                 f'<circle cx="{x + 1.6}" cy="54.6" r="2" fill="#fff"/><circle cx="{x - 1.4}" cy="59.6" r=".9" fill="#fff"/>')
    p.append('<circle cx="42" cy="66" r="4" fill="#F9423A" opacity=".22"/><circle cx="78" cy="66" r="4" fill="#F9423A" opacity=".22"/>')
    p.append(f'<path d="M53 69 Q60 76 67 69" fill="#fff" stroke="{INK}" stroke-width="2.4" stroke-linecap="round"/>')
    if "mustache" in gear:
        p.append(f'<path d="M50 66 Q55 62 60 65 Q65 62 70 66 Q65 68 60 67 Q55 68 50 66 Z" fill="{h}" {ow(1.4)}/>')
    if "wrinkles" in gear:
        p.append('<path d="M40 50 Q44 48 46 50 M74 50 Q76 48 80 50 M52 40 Q60 38 68 40" fill="none" stroke="#a16207" '
                 'stroke-width="1.3" opacity=".6"/>')

    # headwear
    if "putong" in gear:  # red head cloth of a datu
        p.append(f'<path d="M32 42 Q60 28 88 42 L88 34 Q60 20 32 34 Z" fill="{trim}" {o}/>'
                 f'<path d="M86 36 Q100 30 104 40 Q96 38 88 42 Z" fill="{trim}" {ow(2)}/>')
    if "turban" in gear:
        p.append(f'<path d="M30 44 Q28 16 60 14 Q92 16 90 44 Q60 32 30 44 Z" fill="#f8fafc" {o}/>'
                 f'<path d="M34 34 Q60 22 86 34" fill="none" stroke="{trim}" stroke-width="3"/>'
                 f'<circle cx="60" cy="26" r="4.5" fill="#dc2626" {ow(1.6)}/>')
    if "bandana" in gear:
        p.append(f'<path d="M32 44 Q60 30 88 44 L88 38 Q60 24 32 38 Z" fill="{trim}" {o}/>'
                 f'<path d="M86 40 L98 50 L94 38 Z" fill="{trim}" {ow(1.8)}/>')
    if "buri" in gear:  # straw hat of the Katipuneros
        p.append(f'<path d="M22 40 Q60 28 98 40 Q60 46 22 40 Z" fill="#e7c98a" {o}/>'
                 f'<path d="M40 38 Q42 20 60 20 Q78 20 80 38 Z" fill="#d6b07a" {o}/>'
                 f'<path d="M40 34 Q60 28 80 34" fill="none" stroke="#dc2626" stroke-width="3"/>')
    if "hat" in gear:  # general's wide hat
        p.append(f'<path d="M20 40 Q60 30 100 40 Q60 48 20 40 Z" fill="{color}" {o}/>'
                 f'<path d="M38 38 Q40 18 60 18 Q80 18 82 38 Z" fill="{color}" {o}/>'
                 f'<path d="M39 34 Q60 28 81 34" fill="none" stroke="{trim}" stroke-width="3"/>')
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
    return "data:image/svg+xml;base64," + base64.b64encode(_svg(_id(cid), locked).encode()).decode()


def name(cid: str | None) -> str:
    return HEROES[_id(cid)][0]


label = name


def info(cid: str | None) -> dict:
    n, title, era, lvl, *_rest, fact = HEROES[_id(cid)]
    return {"name": n, "line": title, "era": era, "rarity": era, "level": lvl, "color": ERAS[era][0], "fact": fact}


def img(cid: str | None, size: int = 40, cls: str = "av") -> str:
    return f'<img class="{cls}" src="{uri(cid)}" width="{size}" height="{size}" alt="{name(cid)}">'


def photo_from_upload(data: bytes) -> str:
    """Turns an uploaded picture into a small square JPEG data URI (about 20 KB)."""
    import io
    from PIL import Image, ImageOps
    try:
        im = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    except Exception:  # noqa: BLE001 - any unreadable file
        raise ValueError("That file is not a picture. Use a JPG or PNG photo.") from None
    side = min(im.size)
    left, top = (im.width - side) // 2, max(0, (im.height - side) // 3)  # keep the face, usually in the upper part
    im = im.crop((left, top, left + side, top + side)).resize((256, 256), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=82, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()


def initials_uri(full_name: str) -> str:
    """A simple badge with a teacher's initials, until they upload a photo."""
    words = [w for w in (full_name or "").replace(".", " ").split() if w[0].isalpha()]
    if len(words) > 1 and words[0].lower() in ("mr", "ms", "mrs", "miss", "sir", "maam", "ma'am", "dr", "teacher", "gng", "g"):
        words = words[1:]
    letters = ("".join(w[0] for w in words[:2]) or "T").upper()
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="t" x1="0" y1="0" '
           f'x2="1" y2="1"><stop offset="0" stop-color="#0038A8"/><stop offset="1" stop-color="#F9423A"/></linearGradient>'
           f'</defs><circle cx="60" cy="60" r="58" fill="url(#t)"/><text x="60" y="60" text-anchor="middle" '
           f'dominant-baseline="central" font-family="Arial,Helvetica,sans-serif" font-size="46" font-weight="700" '
           f'fill="#fff">{letters}</text></svg>')
    return "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode()


def user_uri(user: dict) -> str:
    """The picture for any user: a teacher's photo or initials, a student's hero."""
    if user.get("role") == "teacher":
        return user.get("photo") or initials_uri(user.get("name", ""))
    return uri(pick(user))


def user_img(user: dict, size: int = 40, cls: str = "av") -> str:
    style = ' style="border-radius:50%;object-fit:cover"' if user.get("role") == "teacher" else ""
    return f'<img class="{cls}" src="{user_uri(user)}" width="{size}" height="{size}" alt=""{style}>'


def default_for(user_id: str) -> str:
    """Until someone chooses, give them a steady early hero."""
    firsts = [k for k, v in HEROES.items() if v[3] == 1]
    return firsts[sum(map(ord, user_id or "x")) % len(firsts)]


def pick(user: dict) -> str:
    a = LEGACY.get(user.get("avatar") or "", user.get("avatar") or "")
    return a if a in HEROES else default_for(user.get("id") or user.get("student_id") or "")
