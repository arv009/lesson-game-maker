"""Profile pictures: everyone (students and teachers) uses their own photo.

Until someone uploads a photo, a round badge with their initials is shown. Photos are cut into a
small square JPEG and kept in the database as a data URI, so they also work without image files.
"""
import base64
import io
from html import escape

# Badge colours for people with no photo yet: teachers get the flag blue and red,
# students one of these pairs (always the same pair for the same person).
TEACHER_COLORS = ("#0038A8", "#F9423A")
STUDENT_COLORS = [("#0038A8", "#3b82f6"), ("#F9423A", "#fb923c"), ("#15803d", "#4ade80"),
                  ("#7c3aed", "#c084fc"), ("#b45309", "#facc15"), ("#0e7490", "#22d3ee")]
TITLES = ("mr", "ms", "mrs", "miss", "sir", "maam", "ma'am", "dr", "teacher", "gng", "g")


def photo_from_upload(data: bytes) -> str:
    """Turns an uploaded picture into a small square JPEG data URI (about 20 KB)."""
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


def initials_uri(full_name: str, colors: tuple[str, str] = TEACHER_COLORS) -> str:
    """A round badge with someone's initials, until they upload a photo."""
    words = [w for w in (full_name or "").replace(".", " ").split() if w[0].isalpha()]
    if len(words) > 1 and words[0].lower() in TITLES:
        words = words[1:]
    letters = escape(("".join(w[0] for w in words[:2]) or "?").upper())
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="t" x1="0" y1="0" '
           f'x2="1" y2="1"><stop offset="0" stop-color="{colors[0]}"/><stop offset="1" stop-color="{colors[1]}"/>'
           f'</linearGradient></defs><circle cx="60" cy="60" r="58" fill="url(#t)"/><text x="60" y="60" '
           f'text-anchor="middle" dominant-baseline="central" font-family="Arial,Helvetica,sans-serif" font-size="46" '
           f'font-weight="700" fill="#fff">{letters}</text></svg>')
    return "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode()


def user_uri(user: dict) -> str:
    """Anyone's picture: their photo, else their initials."""
    if user.get("photo"):
        return user["photo"]
    if user.get("role") == "teacher":
        return initials_uri(user.get("name", ""))
    key = user.get("id") or user.get("student_id") or user.get("name") or "x"
    return initials_uri(user.get("name", ""), STUDENT_COLORS[sum(map(ord, key)) % len(STUDENT_COLORS)])


def user_img(user: dict, size: int = 40, cls: str = "av") -> str:
    return (f'<img class="{cls}" src="{user_uri(user)}" width="{size}" height="{size}" alt="" '
            f'style="border-radius:50%;object-fit:cover">')
