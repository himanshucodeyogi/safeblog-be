"""Generate Google Play store assets for Safe Blog.

Outputs (all 24-bit RGB, no alpha):
  playstore/assets/play_icon_512.png            512x512
  playstore/assets/feature_graphic_1024x500.png 1024x500
  playstore/assets/screenshots/*.png            1080x1920 (4 screenshots)

The two chat screenshots and two chat-list screenshots in the repository root
are real device captures that contain personal contact names and a phone
number. This script sanitises them (replaces names/avatars/phone number with
fictional demo content), trims the Android system navigation bar, and frames
them on a 1080x1920 canvas (Play rejects screenshots taller than 2:1).

Run from the repository root:
    python playstore/tools/generate_store_assets.py
"""

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "playstore" / "assets"
SHOTS = OUT / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)

FONT_DIR = Path(r"C:\Windows\Fonts")
FONT_REG = str(FONT_DIR / "segoeui.ttf")
FONT_BOLD = str(FONT_DIR / "segoeuib.ttf")

# App screen content ends at y=2272; below that is the translucent Android
# system navigation bar, which we trim out.
CONTENT_HEIGHT = 2272
TARGET_W, TARGET_H = 1080, 1920


def font(path, size):
    return ImageFont.truetype(path, size=size)


# --------------------------------------------------------------------------
# 1. Play icon (512x512, 24-bit PNG, no alpha)
# --------------------------------------------------------------------------
def build_icon():
    im = Image.open(ROOT / "mobile" / "assets" / "images" / "app_logo.png").convert("RGB")
    im = im.resize((512, 512), Image.LANCZOS)
    im.save(OUT / "play_icon_512.png", "PNG", optimize=True)
    print("icon:", im.size, im.mode)


# --------------------------------------------------------------------------
# 2. Feature graphic (1024x500, 24-bit PNG, no alpha)
# --------------------------------------------------------------------------
def build_feature_graphic():
    w, h = 1024, 500
    top = np.array([16, 20, 30], dtype=float)
    bottom = np.array([27, 34, 49], dtype=float)
    arr = np.zeros((h, w, 3), dtype=np.uint8)
    for y in range(h):
        t = y / (h - 1)
        arr[y, :, :] = (top * (1 - t) + bottom * t).astype(np.uint8)
    img = Image.fromarray(arr, "RGB")

    # Soft radial glows (gold behind logo, warm accent bottom-right).
    glow = Image.new("RGB", (w, h), (0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-140, -180, 500, 480), fill=(120, 70, 18))
    gd.ellipse((720, 260, 1180, 720), fill=(22, 52, 84))
    glow = glow.filter(ImageFilter.GaussianBlur(110))
    img = Image.fromarray(
        np.clip(np.array(img, dtype=int) + np.array(glow, dtype=int), 0, 255).astype(np.uint8),
        "RGB",
    )
    d = ImageDraw.Draw(img)

    # Subtle dot grid on the right side.
    for gy in range(40, 470, 34):
        for gx in range(760, 1010, 34):
            d.ellipse((gx, gy, gx + 4, gy + 4), fill=(44, 55, 76))

    # App logo card on the left with rounded corners and shadow.
    logo = Image.open(ROOT / "mobile" / "assets" / "images" / "app_logo.png").convert("RGB")
    logo_size = 300
    logo = logo.resize((logo_size, logo_size), Image.LANCZOS)
    radius = 64
    mask = Image.new("L", (logo_size, logo_size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, logo_size - 1, logo_size - 1), radius=radius, fill=255)

    lx, ly = 62, 100
    # shadow
    shadow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        (lx + 6, ly + 14, lx + logo_size + 6, ly + logo_size + 14), radius=radius, fill=(0, 0, 0, 170)
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(18))
    img = Image.alpha_composite(img.convert("RGBA"), shadow).convert("RGB")
    img.paste(logo, (lx, ly), mask)
    d = ImageDraw.Draw(img)
    # thin gold outline around logo card
    d.rounded_rectangle((lx, ly, lx + logo_size - 1, ly + logo_size - 1), radius=radius, outline=(245, 166, 35), width=3)

    # Text block
    tx = 420
    d.text((tx, 118), "Safe Blog", font=font(FONT_BOLD, 94), fill=(246, 240, 228))
    d.text((tx + 2, 236), "Write freely. Chat privately.", font=font(FONT_BOLD, 38), fill=(245, 166, 35))

    # Divider
    d.rounded_rectangle((tx + 2, 296, tx + 96, 301), radius=2, fill=(245, 166, 35))

    d.text((tx + 2, 322), "Private journal  •  PIN-protected chats", font=font(FONT_REG, 27), fill=(214, 220, 230))
    d.text((tx + 2, 360), "Voice & video calls  •  Dark & light themes", font=font(FONT_REG, 27), fill=(214, 220, 230))

    img.save(OUT / "feature_graphic_1024x500.png", "PNG", optimize=True)
    print("feature graphic:", img.size, img.mode)


# --------------------------------------------------------------------------
# 3. Sanitise real screenshots
# --------------------------------------------------------------------------
def sample_green(arr):
    hdr = arr[120:280, 150:320]
    mask = (hdr[:, :, 1] > hdr[:, :, 0] + 25) & (hdr[:, :, 1] > hdr[:, :, 2] + 25)
    if mask.any():
        return tuple(int(v) for v in hdr[mask].mean(axis=0))
    return (76, 175, 80)


def sanitize_chat(src_name, is_dark):
    arr = np.array(Image.open(ROOT / src_name).convert("RGB"))
    if not is_dark:
        # White bubble over patterned wallpaper: erase only the text/timestamp
        # pixels inside the bubble (turning them white) so the bubble's rounded
        # outline and the wallpaper around it stay pixel-perfect.
        for y in range(1984, 2100):
            row = arr[y, :600].astype(int)
            white = (row[:, 0] > 245) & (row[:, 1] > 245) & (row[:, 2] > 245)
            xs = np.where(white)[0]
            if len(xs) < 100:
                continue
            l, r = int(xs.min()), int(xs.max())
            for x in range(l + 5, r - 4):
                px = arr[y, x]
                if px[0] < 245 or px[1] < 245 or px[2] < 245:
                    arr[y, x] = (255, 255, 255)

    img = Image.fromarray(arr, "RGB")
    d = ImageDraw.Draw(img)
    header_bg = (34, 46, 60) if is_dark else (63, 131, 176)
    bubble_bg = (29, 39, 51) if is_dark else (255, 255, 255)
    msg_bg = (21, 30, 39) if is_dark else None

    # --- header: avatar initials "RS" -> "DC"
    green = sample_green(arr.astype(int))
    d.ellipse((172, 136, 297, 261), fill=green)
    d.text((234.5, 198.5), "DC", font=font(FONT_BOLD, 46), fill=(255, 255, 255), anchor="mm")

    # --- header: contact name -> Demo Contact
    d.rectangle((313, 132, 820, 205), fill=header_bg)
    d.text((325, 171), "Demo Contact", font=font(FONT_BOLD, 52),
           fill=(242, 245, 249) if is_dark else (255, 255, 255), anchor="lm")

    # --- quoted sender name -> Demo User
    d.rectangle((76, 358, 520, 424), fill=bubble_bg)
    d.text((84, 392), "Demo User", font=font(FONT_BOLD, 42),
           fill=(111, 190, 215) if is_dark else (55, 132, 180), anchor="lm")

    # --- bottom bubble that contained a real phone number
    if is_dark:
        d.rectangle((12, 1980, 505, 2110), fill=msg_bg)
    else:
        d.text((56, 2042), "Let's catch up soon!", font=font(FONT_REG, 40),
               fill=(45, 110, 165), anchor="lm")

    # Trim Android system nav bar.
    img = img.crop((0, 0, 1080, CONTENT_HEIGHT))
    return img


# Fictional chat-list rows: (name, preview, time, avatar initials, colour)
DEMO_ROWS = [
    ("Archived Chats", "Old notes and saved conversations", "Mon", "A", (62, 142, 208)),
    ("Design Team", "Priya: Shared the new mockups for review", "Wed", "DT", (76, 175, 122)),
    ("Weekend Book Club", "Rahul: Chapter 4 was amazing!", "Fri", "WB", (142, 124, 195)),
    ("Travel Diaries", "Meera: Sending the itinerary tonight", "Fri", "TD", (224, 138, 60)),
    ("Study Group", "Aman: Notes are uploaded in the drive", "9 Oct", "SG", (47, 166, 160)),
    ("College Friends", "Neha: Are we meeting at 7?", "7:56 pm", "CF", (62, 142, 208)),
    ("Photography Club", "Rohan: Great shots from yesterday!", "7:54 pm", "PC", (196, 110, 150)),
    ("Family Group", "Mom: Call me when you are free", "6:58 pm", "FG", (76, 175, 122)),
    ("Weekend Trip", "Dev: Booking confirmed for Saturday!", "5:15 pm", "WT", (224, 138, 60)),
]

HOME_ROWS = [
    # (cover_top, cover_bottom, avatar_center_y)
    (287, 507, 392.5),
    (544, 770, 656.0),
    (772, 1000, 884.5),
    (1002, 1228, 1113.5),
    (1230, 1457, 1342.5),
    (1494, 1720, 1605.5),
    (1722, 1950, 1835.0),
    (1952, 2178, 2063.5),
    (2182, 2272, 2292.5),
]


def sanitize_home(src_name, is_dark):
    arr = np.array(Image.open(ROOT / src_name).convert("RGB"))
    img = Image.fromarray(arr, "RGB")
    d = ImageDraw.Draw(img)

    row_bg = (29, 39, 51) if is_dark else (255, 255, 255)
    name_c = (243, 246, 250) if is_dark else (20, 20, 20)
    prev_c = (147, 162, 177) if is_dark else (112, 122, 132)
    time_c = (130, 146, 160) if is_dark else (130, 140, 150)

    f_name = font(FONT_BOLD, 46)
    f_prev = font(FONT_REG, 40)
    f_time = font(FONT_REG, 30)
    f_init = font(FONT_BOLD, 56)

    for idx, ((top, bottom, cy), (name, preview, time, initials, color)) in enumerate(zip(HOME_ROWS, DEMO_ROWS)):
        near_button = idx >= 7
        x_right = 866 if near_button else 1078

        # Wipe old private text (names, previews, times, badges).
        y0 = top + 2 if idx in (0, 7) else top
        y1 = bottom - 1 if idx < 7 else bottom
        if idx == 8:
            y0, y1 = 2202, 2272
        d.rectangle((205, y0, x_right, y1), fill=row_bg)

        # Cover old avatar with a neutral initials avatar.
        d.ellipse((18, int(cy) - 86, 190, int(cy) + 86), fill=color)
        d.text((104, cy + 2), initials, font=f_init, fill=(255, 255, 255), anchor="mm")

        # Draw demo name / preview.
        d.text((220, cy - 40), name, font=f_name, fill=name_c, anchor="lm")
        if idx != 8:
            d.text((220, cy + 34), preview, font=f_prev, fill=prev_c, anchor="lm")

        # Draw time (kept original on rows near the compose button).
        if not near_button:
            d.text((1052, cy - 40), time, font=f_time, fill=time_c, anchor="rm")

    img = img.crop((0, 0, 1080, CONTENT_HEIGHT))
    return img


# --------------------------------------------------------------------------
# 4. Frame a 1080x2272 sanitised capture as a 1080x1920 store screenshot
# --------------------------------------------------------------------------
def frame_screenshot(img, out_name):
    w, h = img.size  # 1080 x 2272
    # Blurred full-bleed background derived from the (already sanitised) image.
    bg = img.resize((TARGET_W, TARGET_H), Image.LANCZOS).filter(ImageFilter.GaussianBlur(38))
    bg = Image.eval(bg, lambda v: int(v * 0.72))
    # Dim slightly with a dark overlay so the sharp screenshot stands out.
    bg = Image.blend(bg, Image.new("RGB", bg.size, (10, 14, 22)), 0.35)
    canvas = bg.copy()

    fg_w = round(w * TARGET_H / h)  # ~913
    fg = img.resize((fg_w, TARGET_H), Image.LANCZOS)
    x = (TARGET_W - fg_w) // 2

    # Soft drop shadow behind the sharp screenshot.
    shadow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rectangle((x - 6, 0, x + fg_w + 6, TARGET_H), fill=(0, 0, 0, 180))
    shadow = shadow.filter(ImageFilter.GaussianBlur(16))
    canvas = Image.alpha_composite(canvas.convert("RGBA"), shadow).convert("RGB")
    canvas.paste(fg, (x, 0))
    canvas.save(SHOTS / out_name, "PNG", optimize=True)
    print("screenshot:", out_name, canvas.size, canvas.mode)


def main():
    build_icon()
    build_feature_graphic()

    jobs = [
        ("privatechatdarkhome.jpg", True, "01_chat_list_dark.png", "home"),
        ("privatechatdark.jpg", True, "02_chat_dark.png", "chat"),
        ("privatechatwhitehome.jpg", False, "03_chat_list_light.png", "home"),
        ("privatechatwhite.jpg", False, "04_chat_light.png", "chat"),
    ]
    for src, is_dark, out_name, kind in jobs:
        shot = sanitize_home(src, is_dark) if kind == "home" else sanitize_chat(src, is_dark)
        frame_screenshot(shot, out_name)


if __name__ == "__main__":
    main()
