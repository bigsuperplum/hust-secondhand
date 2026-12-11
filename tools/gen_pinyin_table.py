# -*- coding: utf-8 -*-
"""生成 data/pinyinTable.js：GB2312 一级汉字（3755 个最常用字）的拼音首字母表。

小程序端不引入任何 npm 依赖，所以把常用字的“首字母”压成两张等长字符串：
    CHARS[i] 对应 INITIALS[i]
运行时用 Map 查表（见 utils/pinyinUtil.js），多音字取 pypinyin 的默认读音。

用法（项目根目录）:
    python tools/gen_pinyin_table.py
依赖: pypinyin
"""
import os

from pypinyin import Style, pinyin

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data', 'pinyinTable.js')


def level1_chars():
    """GB2312 一级汉字：区码 16-55，位码 1-94。"""
    chars = []
    for row in range(0xB0, 0xD8):
        for col in range(0xA1, 0xFF):
            try:
                chars.append(bytes([row, col]).decode('gb2312'))
            except UnicodeDecodeError:
                pass
    return chars


def main():
    chars = level1_chars()
    initials = []
    for ch in chars:
        letter = pinyin(ch, style=Style.FIRST_LETTER, strict=False)[0][0]
        letter = letter.lower()
        initials.append(letter if len(letter) == 1 and 'a' <= letter <= 'z' else '?')
    assert len(chars) == len(initials)
    bad = [(c, i) for c, i in zip(chars, initials) if i == '?']
    if bad:
        raise SystemExit('unexpected initials: %r' % bad[:10])
    with open(OUT, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('// 由 tools/gen_pinyin_table.py 生成，请勿手改。\n')
        fh.write('// GB2312 一级汉字（%d 个）及其拼音首字母，CHARS[i] 对应 INITIALS[i]。\n' % len(chars))
        fh.write("'use strict'\n\n")
        fh.write("const CHARS =\n  '%s'\n\n" % ''.join(chars))
        fh.write("const INITIALS =\n  '%s'\n\n" % ''.join(initials))
        fh.write('module.exports = { CHARS, INITIALS }\n')
    print('wrote %s (%d chars)' % (os.path.relpath(OUT, ROOT), len(chars)))


if __name__ == '__main__':
    main()
