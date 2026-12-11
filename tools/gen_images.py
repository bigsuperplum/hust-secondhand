# -*- coding: utf-8 -*-
"""生成小程序用到的全部 PNG（商品占位图 / 图标 / 头像 / 空状态 / 徽章）。

用法（项目根目录）:
    python tools/gen_images.py                 # 读取 tools/images.manifest.json，输出到 images/
    python tools/gen_images.py --sheet         # 额外生成 tools/_contact_sheet.png 供人工检查

依赖: Pillow。所有图形都由代码绘制，不依赖任何外部素材。
"""
import json
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST = os.path.join(ROOT, 'tools', 'images.manifest.json')
FONT_REG = r'C:\Windows\Fonts\msyh.ttc'
FONT_BOLD = r'C:\Windows\Fonts\msyhbd.ttc'
WHITE = (255, 255, 255, 255)


# ---------------------------------------------------------------- 颜色与字体
def rgb(h, a=255):
    h = h.lstrip('#')
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def mix(c1, c2, t):
    c1, c2 = rgb(c1) if isinstance(c1, str) else c1, rgb(c2) if isinstance(c2, str) else c2
    return tuple(int(round(c1[i] + (c2[i] - c1[i]) * t)) for i in range(4))


def darken(c, f):
    return mix(c, '#000000', 1 - f)


def lighten(c, f):
    return mix(c, '#FFFFFF', f)


_font_cache = {}


def font(size, bold=False):
    key = (int(size), bold)
    if key not in _font_cache:
        _font_cache[key] = ImageFont.truetype(FONT_BOLD if bold else FONT_REG, int(size))
    return _font_cache[key]


def text_w(draw, s, f):
    box = draw.textbbox((0, 0), s, font=f)
    return box[2] - box[0]


def wrap_cjk(draw, s, f, max_w):
    """按字符折行；连续的英文/数字不拆开。"""
    tokens, buf = [], ''
    for ch in s:
        if ch.isascii() and (ch.isalnum() or ch in '.-+'):
            buf += ch
        else:
            if buf:
                tokens.append(buf)
                buf = ''
            tokens.append(ch)
    if buf:
        tokens.append(buf)
    lines, cur = [], ''
    for tk in tokens:
        if cur and text_w(draw, cur + tk, f) > max_w:
            lines.append(cur.rstrip())
            cur = tk.lstrip()
        else:
            cur += tk
    if cur:
        lines.append(cur.rstrip())
    return lines


def fit_text(draw, s, max_w, max_size, min_size, max_lines=1, bold=True):
    """返回 (font, lines)。从大到小找第一个能放进 max_w × max_lines 的字号。"""
    size = max_size
    while size >= min_size:
        f = font(size, bold)
        lines = wrap_cjk(draw, s, f, max_w)
        if len(lines) <= max_lines and all(text_w(draw, ln, f) <= max_w for ln in lines):
            return f, lines
        size -= 2
    f = font(min_size, bold)
    return f, wrap_cjk(draw, s, f, max_w)


# ---------------------------------------------------------------- 几何
def circle_pts(cx, cy, r, a0, a1, n=48):
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / n)),
             cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / n))) for i in range(n + 1)]


def bezier(p0, p1, p2, n=16):
    out = []
    for i in range(n + 1):
        t = i / n
        out.append(((1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t ** 2 * p2[0],
                    (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t ** 2 * p2[1]))
    return out


def round_poly(pts, r, closed=True, n=6):
    out = []
    total = len(pts)
    for i in range(total):
        if not closed and (i == 0 or i == total - 1):
            out.append(pts[i])
            continue
        p0, p1, p2 = pts[(i - 1) % total], pts[i], pts[(i + 1) % total]
        v1 = (p0[0] - p1[0], p0[1] - p1[1])
        v2 = (p2[0] - p1[0], p2[1] - p1[1])
        l1, l2 = math.hypot(*v1), math.hypot(*v2)
        rr = min(r, l1 / 2, l2 / 2)
        a = (p1[0] + v1[0] / l1 * rr, p1[1] + v1[1] / l1 * rr)
        b = (p1[0] + v2[0] / l2 * rr, p1[1] + v2[1] / l2 * rr)
        out.extend(bezier(a, p1, b, n))
    return out


def heart_pts(cx, cy, s, n=72):
    out = []
    for i in range(n):
        t = 2 * math.pi * i / n
        x = 16 * math.sin(t) ** 3
        y = -(13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t))
        out.append((cx + x * s / 32.0, cy + y * s / 32.0))
    return out


# ---------------------------------------------------------------- 画布
class Painter:
    """所有坐标都写在 0..U 的逻辑坐标系里，由 k 换算到超采样像素。"""

    def __init__(self, px, ss, units):
        self.px, self.ss, self.u = px, ss, units
        self.k = px * ss / float(units)
        self.im = Image.new('RGBA', (px * ss, px * ss), (0, 0, 0, 0))
        self.d = ImageDraw.Draw(self.im)

    def _p(self, pts):
        return [(x * self.k, y * self.k) for x, y in pts]

    def _b(self, box):
        return [v * self.k for v in box]

    def rect(self, box, fill=None, r=0, outline=None, width=0):
        if r > 0:
            self.d.rounded_rectangle(self._b(box), radius=r * self.k, fill=fill, outline=outline,
                                     width=max(1, int(round(width * self.k))))
        else:
            self.d.rectangle(self._b(box), fill=fill, outline=outline, width=max(1, int(round(width * self.k))))

    def ellipse(self, box, fill=None, outline=None, width=0):
        self.d.ellipse(self._b(box), fill=fill, outline=outline, width=max(1, int(round(width * self.k))))

    def circle(self, cx, cy, r, fill=None, outline=None, width=0):
        self.ellipse([cx - r, cy - r, cx + r, cy + r], fill=fill, outline=outline, width=width)

    def poly(self, pts, fill):
        self.d.polygon(self._p(pts), fill=fill)

    def line(self, pts, color, w, closed=False):
        """圆头圆角的折线（每个顶点补一个圆）。"""
        pts = self._p(pts)
        if closed:
            pts = pts + [pts[0], pts[1]]
        self.d.line(pts, fill=color, width=max(1, int(round(w * self.k))), joint='curve')
        r = w * self.k / 2.0
        for x, y in pts:
            self.d.ellipse([x - r, y - r, x + r, y + r], fill=color)

    def arc(self, cx, cy, r, a0, a1, color, w, n=64):
        self.line(circle_pts(cx, cy, r, a0, a1, n), color, w)

    def text(self, xy, s, f, fill, anchor='mm'):
        self.d.text((xy[0] * self.k, xy[1] * self.k), s, font=f, fill=fill, anchor=anchor)

    def text_block(self, cx, cy, lines, f, fill, gap):
        """多行文字整体垂直居中于 cy。"""
        asc, desc = f.getmetrics()
        lh = asc + desc
        total = lh * len(lines) + gap * (len(lines) - 1)
        y = cy - total / 2.0
        for ln in lines:
            self.d.text((cx * self.k, (y + lh / 2.0) * self.k), ln, font=f, fill=fill, anchor='mm')
            y += lh + gap

    def shadow(self, box, r, blur, alpha=60, color=(15, 23, 42)):
        layer = Image.new('RGBA', self.im.size, (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        ld.rounded_rectangle(self._b(box), radius=r * self.k, fill=color + (alpha,))
        layer = layer.filter(ImageFilter.GaussianBlur(blur * self.k))
        self.im.alpha_composite(layer)
        self.d = ImageDraw.Draw(self.im)

    def shadow_ellipse(self, box, blur, alpha=46, color=(15, 23, 42)):
        layer = Image.new('RGBA', self.im.size, (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        ld.ellipse(self._b(box), fill=color + (alpha,))
        layer = layer.filter(ImageFilter.GaussianBlur(blur * self.k))
        self.im.alpha_composite(layer)
        self.d = ImageDraw.Draw(self.im)

    def finish(self):
        return self.im.resize((self.px, self.px), Image.LANCZOS)


# ---------------------------------------------------------------- 线性图标（24 网格）
def icon_home(p, c, w, filled=False):
    if filled:
        p.poly([(12, 2.2), (22.2, 11), (19.6, 11), (19.6, 21), (14.6, 21), (14.6, 14.4), (9.4, 14.4),
                (9.4, 21), (4.4, 21), (4.4, 11), (1.8, 11)], c)
    else:
        p.line(round_poly([(3, 10.6), (12, 3), (21, 10.6)], 1.2, closed=False), c, w)
        p.line(round_poly([(5.2, 9.2), (5.2, 20.2), (18.8, 20.2), (18.8, 9.2)], 1.6, closed=False), c, w)
        p.line(round_poly([(9.6, 20.2), (9.6, 14.2), (14.4, 14.2), (14.4, 20.2)], 0.8, closed=False), c, w)


def icon_user(p, c, w, filled=False):
    if filled:
        p.circle(12, 8, 4.4, fill=c)
        p.poly(bezier((3.2, 21), (12, 12.2), (20.8, 21), 24), c)
        p.rect([3.2, 20, 20.8, 21.6], fill=c, r=0.8)
    else:
        p.circle(12, 8, 4.2, outline=c, width=w)
        p.line(bezier((4, 20.6), (12, 11.4), (20, 20.6), 24), c, w)


def icon_plus_tab(p, c, active):
    """底部中间“发布”入口：蓝色实心圆 + 白色加号（未选中也是高亮色）。"""
    ring = rgb('#1D4ED8') if active else rgb('#2563EB')
    p.circle(12, 12, 11.2, fill=ring)
    if active:
        p.circle(12, 12, 9.2, outline=rgb('#93C5FD'), width=0.7)
    p.line([(12, 7), (12, 17)], WHITE, 2.6)
    p.line([(7, 12), (17, 12)], WHITE, 2.6)


def icon_search(p, c, w):
    p.circle(11, 11, 7, outline=c, width=w)
    p.line([(16.2, 16.2), (21, 21)], c, w)


def icon_scan(p, c, w):
    p.line(round_poly([(3, 8), (3, 3), (8, 3)], 1.4, closed=False), c, w)
    p.line(round_poly([(16, 3), (21, 3), (21, 8)], 1.4, closed=False), c, w)
    p.line(round_poly([(21, 16), (21, 21), (16, 21)], 1.4, closed=False), c, w)
    p.line(round_poly([(8, 21), (3, 21), (3, 16)], 1.4, closed=False), c, w)
    p.line([(4, 12), (20, 12)], c, w)


def icon_heart(p, c, w, filled=False):
    pts = heart_pts(12, 12.3, 19.5)
    if filled:
        p.poly(pts, c)
    else:
        p.line(pts, c, w, closed=True)


def icon_share(p, c, w):
    p.circle(18, 5, 3, outline=c, width=w)
    p.circle(6, 12, 3, outline=c, width=w)
    p.circle(18, 19, 3, outline=c, width=w)
    p.line([(8.7, 13.5), (15.3, 17.5)], c, w)
    p.line([(15.3, 6.5), (8.7, 10.5)], c, w)


def icon_book(p, c, w):
    p.line(round_poly([(2.5, 4), (6.5, 3.2), (9.5, 4), (12, 6.8), (12, 20.8), (9.5, 19), (2.5, 19.8)], 1.2), c, w, closed=True)
    p.line(round_poly([(21.5, 4), (17.5, 3.2), (14.5, 4), (12, 6.8), (12, 20.8), (14.5, 19), (21.5, 19.8)], 1.2), c, w, closed=True)


def icon_location(p, c, w):
    top = circle_pts(12, 10, 7.6, 142, 398, 40)
    right = bezier(top[-1], (16.6, 18.4), (12, 21.8), 12)
    left = bezier((12, 21.8), (7.4, 18.4), top[0], 12)
    p.line(top + right[1:] + left[1:], c, w, closed=True)
    p.circle(12, 10, 2.8, outline=c, width=w)


def icon_time(p, c, w):
    p.circle(12, 12, 9, outline=c, width=w)
    p.line([(12, 6.8), (12, 12), (15.4, 14.2)], c, w)


def icon_check(p, c, w):
    p.line([(4.5, 12.6), (9.6, 17.6), (19.6, 6.8)], c, w)


def icon_close(p, c, w):
    p.line([(6, 6), (18, 18)], c, w)
    p.line([(18, 6), (6, 18)], c, w)


def icon_arrow_right(p, c, w):
    p.line([(9, 5), (16, 12), (9, 19)], c, w)


def icon_filter(p, c, w):
    p.line(round_poly([(3, 5), (21, 5), (14.2, 12.8), (14.2, 19.4), (9.8, 21.2), (9.8, 12.8)], 1.2), c, w, closed=True)


def icon_plus(p, c, w):
    p.line([(12, 5), (12, 19)], c, w)
    p.line([(5, 12), (19, 12)], c, w)


def icon_trash(p, c, w):
    p.line([(3.5, 6.4), (20.5, 6.4)], c, w)
    p.line(round_poly([(9.2, 6.4), (9.2, 3.8), (14.8, 3.8), (14.8, 6.4)], 0.9, closed=False), c, w)
    p.line(round_poly([(6.2, 6.4), (7.1, 20.4), (16.9, 20.4), (17.8, 6.4)], 1.4, closed=False), c, w)
    p.line([(10.2, 10.6), (10.2, 16.2)], c, w)
    p.line([(13.8, 10.6), (13.8, 16.2)], c, w)


def icon_copy(p, c, w):
    p.rect([9, 9, 20.4, 20.4], r=2.2, outline=c, width=w)
    p.line(round_poly([(5.2, 15.2), (4.4, 15.2), (3.2, 14), (3.2, 4.4), (4.4, 3.2), (14, 3.2), (15.2, 4.4),
                       (15.2, 5.2)], 1.6, closed=False), c, w)


def icon_shield(p, c, w):
    p.line(round_poly([(12, 2.4), (20, 5.2), (20, 12), (12, 21.6), (4, 12), (4, 5.2)], 2.0), c, w, closed=True)
    p.line([(8.8, 11.8), (11.2, 14.2), (15.4, 9.4)], c, w)


def icon_graduation(p, c, w):
    p.line(round_poly([(12, 4), (22, 9), (12, 14), (2, 9)], 1.0), c, w, closed=True)
    p.line([(6, 11.2), (6, 16.4)] + bezier((6, 16.4), (12, 20.4), (18, 16.4), 16)[1:] + [(18, 11.2)], c, w)
    p.line([(22, 9), (22, 14.4)], c, w)


def icon_refresh(p, c, w):
    p.arc(12, 12, 8.2, 150, 300, c, w)
    p.line([(18.2, 5.2), (19.6, 10.4), (14.4, 9.4)], c, w)
    p.arc(12, 12, 8.2, -30, 120, c, w)
    p.line([(5.8, 18.8), (4.4, 13.6), (9.6, 14.6)], c, w)


def icon_wechat(p, c, w):
    """通用聊天气泡（不仿制任何品牌标识）。"""
    p.line(circle_pts(12, 10.6, 8.6, -52, 232, 48), c, w)
    p.line([(6.8, 16.4), (5.2, 21), (10.6, 18.6)], c, w)
    p.circle(9, 10, 1.15, fill=c)
    p.circle(15, 10, 1.15, fill=c)


def icon_qq(p, c, w):
    p.rect([2.6, 4.6, 21.4, 17.6], r=5, outline=c, width=w)
    p.line([(8, 17.6), (6.4, 21.2), (12, 17.6)], c, w)
    f = font(int(7.2 * p.k), True)
    p.text((12, 10.9), 'QQ', f, c)


def icon_camera(p, c, w):
    p.line(round_poly([(3, 8), (5, 6.4), (7.4, 6.4), (9, 4.2), (15, 4.2), (16.6, 6.4), (19, 6.4), (21, 8),
                       (21, 19.6), (3, 19.6)], 2.0), c, w, closed=True)
    p.circle(12, 13, 3.6, outline=c, width=w)


def icon_warning(p, c, w):
    p.line(round_poly([(12, 3.4), (21.8, 20.2), (2.2, 20.2)], 2.0), c, w, closed=True)
    p.line([(12, 9.4), (12, 14.2)], c, w)
    p.circle(12, 17.2, 1.1, fill=c)


def icon_sort(p, c, w):
    p.line([(7, 4.4), (7, 19.6)], c, w)
    p.line([(3.4, 8), (7, 4.2), (10.6, 8)], c, w)
    p.line([(17, 19.6), (17, 4.4)], c, w)
    p.line([(13.4, 16), (17, 19.8), (20.6, 16)], c, w)


def icon_edit(p, c, w):
    p.line(round_poly([(16.6, 3.4), (20.6, 7.4), (7.4, 20.6), (3, 21), (3.4, 16.6)], 1.2), c, w, closed=True)
    p.line([(14.4, 5.6), (18.4, 9.6)], c, w)
    p.line([(12.4, 20.8), (21, 20.8)], c, w)


def icon_chevron_down(p, c, w):
    p.line([(6, 9), (12, 15), (18, 9)], c, w)


def icon_tag(p, c, w):
    p.line(round_poly([(2.6, 2.6), (12, 2.6), (21, 11.6), (12.4, 20.2), (2.6, 10.4)], 1.8), c, w, closed=True)
    p.circle(7.2, 7.2, 1.3, fill=c)


def icon_mail(p, c, w):
    p.rect([3, 5, 21, 19], r=2.2, outline=c, width=w)
    p.line(round_poly([(3.6, 7), (12, 13), (20.4, 7)], 1.0, closed=False), c, w)


def icon_key(p, c, w):
    p.circle(8, 15.4, 4.2, outline=c, width=w)
    p.line([(11, 12.4), (20.4, 3)], c, w)
    p.line([(16.6, 6.8), (19.6, 9.8)], c, w)
    p.line([(14, 9.4), (16.2, 11.6)], c, w)


def icon_box(p, c, w):
    p.line(round_poly([(3, 7.6), (12, 3.2), (21, 7.6), (21, 16.4), (12, 20.8), (3, 16.4)], 1.2), c, w, closed=True)
    p.line([(3, 7.6), (12, 12), (21, 7.6)], c, w)
    p.line([(12, 12), (12, 20.8)], c, w)


ICON_DRAWERS = {
    'home': icon_home, 'user': icon_user, 'plus-tab': icon_plus_tab, 'search': icon_search, 'scan': icon_scan,
    'heart': icon_heart, 'heart-filled': icon_heart, 'share': icon_share, 'book': icon_book,
    'location': icon_location, 'time': icon_time, 'check': icon_check, 'close': icon_close,
    'arrow-right': icon_arrow_right, 'filter': icon_filter, 'plus': icon_plus, 'trash': icon_trash,
    'copy': icon_copy, 'shield': icon_shield, 'graduation': icon_graduation, 'refresh': icon_refresh,
    'wechat': icon_wechat, 'qq': icon_qq, 'camera': icon_camera, 'warning': icon_warning, 'sort': icon_sort,
    'edit': icon_edit, 'chevron-down': icon_chevron_down, 'tag': icon_tag, 'mail': icon_mail, 'key': icon_key,
    'box': icon_box,
}


def draw_icon(size, subject, color, filled=False):
    p = Painter(size, 4, 24)
    c = rgb(color)
    fn = ICON_DRAWERS[subject]
    if subject in ('home', 'user'):
        fn(p, c, 2.0, filled)
    elif subject == 'plus-tab':
        fn(p, c, 2.0, filled)
    elif subject == 'heart-filled':
        fn(p, c, 2.0, True)
    else:
        fn(p, c, 2.0)
    return p.finish()


def draw_tabbar(size, subject, active):
    p = Painter(size, 4, 24)
    c = rgb('#2563EB') if active else rgb('#6B7280')
    if subject == 'plus':
        icon_plus_tab(p, c, active)
    elif subject == 'home':
        icon_home(p, c, 2.0, active)
    else:
        icon_user(p, c, 2.0, active)
    return p.finish()


# ---------------------------------------------------------------- 商品实物插画（800 网格）
INK = rgb('#1F2937')
PAPER = rgb('#F8FAFC')
LINE = rgb('#E5E7EB')


def obj_phone(p, c):
    p.rect([285, 150, 515, 650], fill=INK, r=48)
    p.rect([301, 166, 499, 634], fill=PAPER, r=34)
    p.rect([362, 178, 438, 196], fill=INK, r=9)
    p.rect([321, 226, 479, 396], fill=c['main'], r=18)
    p.rect([341, 254, 421, 272], fill=WHITE, r=9)
    p.rect([341, 286, 401, 300], fill=lighten(c['main'], 0.55), r=7)
    p.circle(447, 356, 22, fill=lighten(c['main'], 0.35))
    p.rect([321, 420, 479, 432], fill=LINE, r=6)
    p.rect([321, 448, 441, 460], fill=LINE, r=6)
    p.rect([321, 476, 459, 488], fill=LINE, r=6)
    for i, col in enumerate(['#F97316', '#10B981', '#8B5CF6', '#F59E0B']):
        p.rect([325 + i * 40, 524, 353 + i * 40, 552], fill=rgb(col), r=9)
    p.rect([342, 596, 458, 604], fill=rgb('#CBD5E1'), r=4)


def obj_laptop(p, c):
    p.rect([170, 186, 630, 500], fill=INK, r=18)
    p.rect([188, 204, 612, 482], fill=PAPER, r=8)
    cols = [c['main'], rgb('#F97316'), rgb('#10B981'), rgb('#8B5CF6')]
    rows = [(110, 0), (190, 1), (150, 2), (230, 0), (90, 3), (170, 1), (130, 2), (60, 0)]
    y = 232
    for w, ci in rows:
        indent = [0, 26, 26, 52, 52, 26, 26, 0][rows.index((w, ci))]
        p.rect([214 + indent, y, 214 + indent + w, y + 13], fill=cols[ci], r=6)
        y += 29
    p.poly(round_poly([(118, 512), (682, 512), (652, 552), (148, 552)], 10), rgb('#CBD5E1'))
    p.rect([118, 512, 682, 528], fill=rgb('#E2E8F0'), r=8)
    p.rect([330, 514, 470, 524], fill=rgb('#94A3B8'), r=5)


def obj_keyboard(p, c):
    p.rect([112, 268, 688, 532], fill=INK, r=30)
    x0, y0, ks, gap = 138, 294, 34, 8
    accent = {(0, 0), (2, 11), (3, 0), (3, 11)}
    for r in range(4):
        for col in range(12):
            if r == 3 and 3 <= col <= 7:
                continue
            x = x0 + col * (ks + gap)
            y = y0 + r * (ks + gap)
            p.rect([x, y, x + ks, y + ks], fill=c['main'] if (r, col) in accent else PAPER, r=7)
    p.rect([x0 + 3 * (ks + gap), y0 + 3 * (ks + gap), x0 + 7 * (ks + gap) + ks, y0 + 3 * (ks + gap) + ks],
           fill=rgb('#CBD5E1'), r=7)


def obj_earbuds(p, c):
    for sx in (-1, 1):
        cx = 400 + sx * 178
        p.rect([cx - 20, 226, cx + 20, 384], fill=WHITE, r=20)
        p.rect([cx - 20, 226, cx + 20, 384], outline=INK, width=6, r=20)
        p.circle(cx - sx * 8, 216, 58, fill=WHITE)
        p.circle(cx - sx * 8, 216, 58, outline=INK, width=6)
        p.circle(cx - sx * 18, 208, 20, fill=c['main'])
    p.rect([240, 330, 560, 600], fill=c['main'], r=80)
    p.line([(258, 440), (542, 440)], darken(c['main'], 0.78), 6)
    p.circle(400, 492, 11, fill=WHITE)


def obj_monitor(p, c):
    p.rect([150, 160, 650, 470], fill=INK, r=18)
    p.rect([168, 178, 632, 452], fill=PAPER, r=8)
    p.rect([192, 202, 392, 300], fill=c['main'], r=12)
    p.rect([212, 222, 312, 238], fill=WHITE, r=8)
    p.rect([212, 252, 282, 264], fill=lighten(c['main'], 0.55), r=6)
    for i, h in enumerate([58, 92, 74, 122]):
        p.rect([432 + i * 46, 428 - h, 462 + i * 46, 428], fill=[c['main'], rgb('#F97316'), rgb('#10B981'), rgb('#8B5CF6')][i], r=8)
    p.rect([192, 326, 392, 338], fill=LINE, r=6)
    p.rect([192, 354, 352, 366], fill=LINE, r=6)
    p.rect([192, 382, 372, 394], fill=LINE, r=6)
    p.rect([366, 470, 434, 548], fill=rgb('#CBD5E1'), r=6)
    p.rect([286, 546, 514, 574], fill=rgb('#94A3B8'), r=14)


def obj_lamp(p, c):
    glow = Image.new('RGBA', p.im.size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.polygon(p._p([(470, 330), (236, 640), (560, 640)]), fill=rgb('#FDE68A', 120))
    glow = glow.filter(ImageFilter.GaussianBlur(26 * p.k))
    p.im.alpha_composite(glow)
    p.d = ImageDraw.Draw(p.im)
    p.line(round_poly([(470, 216), (372, 300), (372, 612)], 16, closed=False), INK, 16)
    p.circle(372, 300, 17, fill=c['main'])
    p.rect([280, 606, 520, 640], fill=INK, r=17)
    p.poly(round_poly([(446, 176), (566, 262), (478, 352), (384, 262)], 22), c['main'])
    p.ellipse([396, 300, 470, 366], fill=rgb('#FEF3C7'))


def obj_kettle(p, c):
    p.line(round_poly([(516, 368), (596, 368), (596, 528), (516, 528)], 30, closed=False), INK, 22)
    p.poly(round_poly([(286, 400), (212, 344), (232, 316), (300, 356)], 10), c['main'])
    p.rect([280, 300, 520, 606], fill=c['soft'], r=44)
    p.rect([352, 392, 448, 548], fill=WHITE, r=26)
    p.rect([352, 470, 448, 548], fill=c['main'], r=26)
    p.rect([280, 300, 520, 606], outline=c['main'], width=6, r=44)
    p.rect([326, 268, 474, 312], fill=INK, r=16)
    p.circle(400, 258, 18, fill=INK)
    p.rect([266, 594, 534, 626], fill=INK, r=16)


def obj_box(p, c):
    p.rect([204, 336, 596, 606], fill=c['main'], r=26)
    p.rect([178, 276, 622, 356], fill=darken(c['main'], 0.82), r=20)
    p.rect([336, 408, 464, 452], fill=darken(c['main'], 0.72), r=22)
    p.rect([330, 492, 470, 566], fill=WHITE, r=10)
    p.rect([348, 512, 430, 522], fill=LINE, r=5)
    p.rect([348, 534, 452, 544], fill=LINE, r=5)


def obj_fan(p, c):
    p.line([(400, 520), (400, 612)], INK, 18)
    p.rect([300, 600, 500, 638], fill=INK, r=19)
    p.circle(400, 356, 176, fill=WHITE)
    for a in (0, 120, 240):
        pts = []
        for i in range(25):
            t = math.radians(a + i * 3.2)
            r = 44 + 104 * math.sin(math.radians(i * 7.2))
            pts.append((400 + r * math.cos(t) * 1.0, 356 + r * math.sin(t) * 1.0))
        p.poly(pts + [(400, 356)], c['main'])
    p.circle(400, 356, 34, fill=INK)
    p.circle(400, 356, 176, outline=INK, width=12)
    p.circle(400, 356, 124, outline=rgb('#CBD5E1'), width=4)
    for a in range(0, 180, 30):
        dx, dy = 176 * math.cos(math.radians(a)), 176 * math.sin(math.radians(a))
        p.line([(400 - dx, 356 - dy), (400 + dx, 356 + dy)], rgb('#CBD5E1'), 4)


def _wheel(p, cx, cy, r, tire=16):
    p.circle(cx, cy, r, fill=WHITE)
    for a in range(0, 180, 30):
        dx, dy = (r - 8) * math.cos(math.radians(a)), (r - 8) * math.sin(math.radians(a))
        p.line([(cx - dx, cy - dy), (cx + dx, cy + dy)], rgb('#CBD5E1'), 4)
    p.circle(cx, cy, r, outline=INK, width=tire)
    p.circle(cx, cy, r * 0.2, fill=INK)


def obj_bike(p, c):
    a, b, cc, d, e, f = (226, 506), (392, 506), (338, 322), (508, 300), (520, 344), (574, 506)
    _wheel(p, a[0], a[1], 118)
    _wheel(p, f[0], f[1], 118)
    p.line([a, cc], c['main'], 14)
    p.line([cc, b], c['main'], 14)
    p.line([b, a], c['main'], 14)
    p.line([cc, d], c['main'], 14)
    p.line([b, e], c['main'], 14)
    p.line([d, e, f], c['main'], 14)
    p.line([d, (498, 258), (552, 248)], INK, 12)
    p.rect([296, 294, 384, 320], fill=INK, r=13)
    p.circle(b[0], b[1], 26, fill=INK)
    p.line([b, (b[0] + 34, b[1] + 44)], INK, 10)
    p.rect([b[0] + 18, b[1] + 40, b[0] + 62, b[1] + 54], fill=INK, r=7)


def obj_scooter(p, c):
    _wheel(p, 246, 566, 46, 14)
    _wheel(p, 580, 566, 46, 14)
    p.rect([246, 500, 600, 548], fill=INK, r=20)
    p.rect([236, 430, 470, 520], fill=c['main'], r=26)
    p.line([(556, 512), (508, 214)], INK, 16)
    p.line([(452, 214), (566, 204)], INK, 14)
    p.line([(344, 404), (344, 440)], INK, 12)
    p.rect([282, 372, 420, 412], fill=INK, r=20)
    p.circle(516, 258, 15, fill=rgb('#FBBF24'))
    p.rect([290, 452, 416, 468], fill=lighten(c['main'], 0.45), r=8)


def obj_skateboard(p, c):
    for x in (240, 560):
        p.rect([x - 22, 384, x + 22, 424], fill=INK, r=6)
        for dx in (-24, 24):
            p.circle(x + dx, 444, 28, fill=INK)
            p.circle(x + dx, 444, 11, fill=c['soft'])
    deck = round_poly([(112, 338), (176, 314), (624, 314), (688, 338), (688, 362), (624, 388), (176, 388), (112, 362)], 22)
    p.poly(deck, c['main'])
    p.line([(180, 326), (620, 326)], darken(c['main'], 0.78), 8)


OBJ_DRAWERS = {
    'phone': obj_phone, 'laptop': obj_laptop, 'keyboard': obj_keyboard, 'earbuds': obj_earbuds,
    'monitor': obj_monitor, 'lamp': obj_lamp, 'kettle': obj_kettle, 'box': obj_box, 'fan': obj_fan,
    'bike': obj_bike, 'scooter': obj_scooter, 'skateboard': obj_skateboard,
}


def stage(p, c):
    """商品图统一舞台：浅色底 + 白色聚光圆 + 地面投影。"""
    p.rect([0, 0, 800, 800], fill=c['soft'])
    p.circle(400, 392, 318, fill=WHITE)
    p.shadow_ellipse([190, 620, 610, 676], 16, 44)


def draw_product(size, subject, hue, pal):
    p = Painter(size, 2, 800)
    c = pal[hue]
    stage(p, c)
    OBJ_DRAWERS[subject](p, c)
    return p.finish()


def draw_detail(size, title, subtitle, hue, subject, pal):
    """“细节图”占位：实物插画 + 底部说明条。"""
    p = Painter(size, 2, 800)
    c = pal[hue]
    stage(p, c)
    if subject == 'book':
        obj_book_plain(p, c)
    else:
        OBJ_DRAWERS[subject](p, c)
    p.rect([120, 624, 680, 760], fill=INK, r=68)
    p.text((400, 668), title, font(44, True), WHITE)
    p.text((400, 722), subtitle, font(30, False), rgb('#D1D5DB'))
    return p.finish()


def obj_book_plain(p, c):
    p.shadow([196, 150, 624, 632], 20, 16, 56)
    p.rect([186, 136, 614, 618], fill=WHITE, r=14)
    p.rect([186, 136, 614, 618], outline=rgb('#E2E8F0'), width=3, r=14)
    p.rect([216, 166, 584, 588], fill=c['soft'], r=8)
    for i in range(7):
        p.rect([246, 208 + i * 50, 554 - (i % 3) * 44, 222 + i * 50], fill=WHITE, r=7)
    p.rect([246, 520, 400, 546], fill=c['main'], r=13)


def draw_book(size, title, subtitle, hue, pal):
    """教材封面占位图：纯色封面 + 书脊 + 标题。"""
    p = Painter(size, 2, 800)
    c = pal[hue]
    p.rect([0, 0, 800, 800], fill=c['soft'])
    p.circle(690, 120, 190, fill=lighten(c['soft'], 0.5))
    p.circle(96, 720, 150, fill=lighten(c['soft'], 0.5))
    p.shadow([194, 132, 634, 716], 22, 20, 70)
    p.rect([180, 112, 620, 700], fill=WHITE, r=20)
    p.rect([180, 112, 606, 700], fill=c['main'], r=20)
    p.rect([180, 112, 232, 700], fill=darken(c['main'], 0.8), r=20)
    p.rect([212, 112, 240, 700], fill=darken(c['main'], 0.8))
    p.rect([258, 168, 580, 404], fill=WHITE, r=12)
    f, lines = fit_text(p.d, title, 280, 66, 30, max_lines=2)
    p.text_block(419, 286, lines, f, INK, -6 if len(lines) > 1 else 0)
    f2, lines2 = fit_text(p.d, subtitle, 290, 30, 20, max_lines=1)
    p.text_block(419, 446, lines2, f2, lighten(c['main'], 0.72), 0)
    for i in range(3):
        p.rect([258, 520 + i * 26, 580 - i * 70, 530 + i * 26], fill=lighten(c['main'], 0.28), r=5)
    p.text((419, 646), '校园二手 · 教材', font(22, False), lighten(c['main'], 0.6))
    return p.finish()


# ---------------------------------------------------------------- 头像 / 空状态 / 徽章
def draw_avatar(size, hue, pal, glyph=None):
    p = Painter(size, 4, 100)
    c = pal[hue]
    p.circle(50, 50, 50, fill=c['main'])
    if glyph:
        f = font(int(52 * p.k), True)
        p.text((50, 49), glyph, f, WHITE)
    else:
        p.circle(50, 38, 17, fill=WHITE)
        p.poly(bezier((18, 92), (50, 48), (82, 92), 24), WHITE)
        p.rect([18, 84, 82, 100], fill=WHITE)
    mask = Image.new('L', p.im.size, 0)
    ImageDraw.Draw(mask).ellipse([0, 0, p.im.size[0] - 1, p.im.size[1] - 1], fill=255)
    out = Image.new('RGBA', p.im.size, (0, 0, 0, 0))
    out.paste(p.im, (0, 0), mask)
    return out.resize((size, size), Image.LANCZOS)


def draw_empty(size, subject, hue, pal):
    p = Painter(size, 4, 240)
    c = pal[hue]
    col = c['main']
    w = 11
    p.circle(120, 120, 104, fill=c['soft'])
    if subject == 'search':
        p.circle(108, 108, 44, outline=col, width=w)
        p.line([(141, 141), (170, 170)], col, w)
        p.line([(94, 108), (122, 108)], col, 8)
    elif subject == 'box':
        p.line(round_poly([(62, 96), (120, 68), (178, 96), (178, 150), (120, 178), (62, 150)], 6), col, w, closed=True)
        p.line([(62, 96), (120, 124), (178, 96)], col, w)
        p.line([(120, 124), (120, 178)], col, w)
    elif subject == 'heart':
        p.line(heart_pts(120, 118, 104), col, w, closed=True)
        p.line([(104, 116), (136, 116)], col, 8)
    else:
        p.circle(120, 120, 52, outline=col, width=w)
        p.line([(120, 94), (120, 146)], col, w)
        p.line([(94, 120), (146, 120)], col, w)
    return p.finish()


def draw_badge(size, title, hue, pal):
    p = Painter(size, 4, 240)
    c = pal[hue]
    p.circle(120, 120, 116, fill=c['main'])
    p.circle(120, 120, 104, outline=lighten(c['main'], 0.35), width=3)
    shield = round_poly([(120, 44), (170, 62), (170, 108), (120, 156), (70, 108), (70, 62)], 12)
    p.poly(shield, WHITE)
    p.line([(98, 100), (114, 116), (144, 82)], c['main'], 11)
    p.text((120, 190), title, font(int(26 * p.k), True), WHITE)
    return p.finish()


# ---------------------------------------------------------------- 主流程
def build(spec, pal, ink, muted):
    kind, size = spec['kind'], spec['size']
    if kind == 'book':
        return draw_book(size, spec['title'], spec['subtitle'], spec['hue'], pal)
    if kind == 'product':
        return draw_product(size, spec['subject'], spec['hue'], pal)
    if kind == 'detail':
        return draw_detail(size, spec['title'], spec['subtitle'], spec['hue'], spec['subject'], pal)
    if kind == 'avatar':
        return draw_avatar(size, spec['hue'], pal, spec.get('glyph'))
    if kind == 'empty':
        return draw_empty(size, spec['subject'], spec['hue'], pal)
    if kind == 'tabbar':
        return draw_tabbar(size, spec['subject'], spec['active'])
    if kind == 'icon':
        return draw_icon(size, spec['subject'], spec['color'])
    if kind == 'badge':
        return draw_badge(size, spec['title'], spec['hue'], pal)
    raise ValueError('unknown kind: %s' % kind)


def save_png(im, path, opaque):
    """不透明图先尝试 256 色调色板量化，把体积压到主包 2MB 限制以内。"""
    if opaque:
        q = im.convert('RGB').quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
        q.save(path, optimize=True)
        if os.path.getsize(path) > im.size[0] * im.size[1] // 8:
            im.convert('RGB').save(path, optimize=True)
    else:
        im.save(path, optimize=True)


def main():
    with open(MANIFEST, encoding='utf-8') as fh:
        manifest = json.load(fh)
    pal = {k: {'main': rgb(v['main']), 'soft': rgb(v['soft'])} for k, v in manifest['palette'].items()}
    out_root = os.path.join(ROOT, manifest['outputDir'])
    total = 0
    made = []
    for spec in manifest['images']:
        im = build(spec, pal, manifest.get('ink'), manifest.get('muted'))
        path = os.path.join(out_root, *spec['path'].split('/'))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        opaque = spec['kind'] in ('book', 'product', 'detail', 'badge')
        save_png(im, path, opaque)
        total += os.path.getsize(path)
        made.append((spec['path'], im))
    print('generated %d images, %.1f KB' % (len(made), total / 1024.0))

    if '--sheet' in sys.argv:
        cell, cols = 200, 10
        rows = (len(made) + cols - 1) // cols
        sheet = Image.new('RGB', (cols * cell, rows * cell), (255, 255, 255))
        for i, (name, im) in enumerate(made):
            thumb = im.resize((cell - 8, cell - 8), Image.LANCZOS)
            bg = Image.new('RGB', thumb.size, (246, 247, 249))
            bg.paste(thumb, (0, 0), thumb)
            sheet.paste(bg, ((i % cols) * cell + 4, (i // cols) * cell + 4))
        sheet.save(os.path.join(ROOT, 'tools', '_contact_sheet.png'))
        print('contact sheet: tools/_contact_sheet.png')


if __name__ == '__main__':
    main()
