#!/usr/bin/env python3
"""打 payload release zip。

结构固定为 home/rincy/…（与 lite flavor 的 strip=0 解包对齐）：
  unzip rincy-payload-x.y.z.zip  →  得到 home/rincy/{src,web,themes,lang,node_modules,…}
full flavor 走 bootstrap 里的载荷，不依赖这个 zip；
lite flavor 首次启动把它解到 files/home/ 下。

用法： python3 scripts/build/build-payload.py [输出路径]
默认输出到仓库根目录 rincy-payload-<版本>.zip
"""
import os
import pathlib
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
# 与 1.12.x 发行包保持一致的文件清单
ITEMS = [
    'README.md', 'quick-start.md',
    'lang', 'src', 'themes', 'web',
    'node_modules',
    'package.json', 'package-lock.json',
    'start.sh', 'start.bat', 'update.sh', 'update.bat',
]


def add(zf: zipfile.ZipFile, path: pathlib.Path, arcname: str) -> None:
    st = path.stat()
    mode = st.st_mode & 0o777
    # 脚本必须可执行：仓库里的权限受 umask 影响，拷到别的机器可能变成 660
    if path.suffix == '.sh':
        mode |= 0o755
    zi = zipfile.ZipInfo(arcname)
    zi.date_time = (2026, 1, 1, 0, 0, 0)
    zi.compress_type = zipfile.ZIP_DEFLATED
    zi.external_attr = (mode & 0xFFFF) << 16
    zf.writestr(zi, path.read_bytes())


def add_dir(zf: zipfile.ZipFile, arcname: str) -> None:
    zi = zipfile.ZipInfo(arcname.rstrip('/') + '/')
    zi.date_time = (2026, 1, 1, 0, 0, 0)
    zi.external_attr = (0o755 & 0xFFFF) << 16 | 0x10
    zf.writestr(zi, b'')


def main() -> int:
    version = ''
    try:
        import json
        version = json.loads((ROOT / 'package.json').read_text(encoding='utf-8')).get('version', '')
    except Exception:
        pass
    out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / f'rincy-payload-{version}.zip'
    n = 0
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for item in ITEMS:
            p = ROOT / item
            if not p.exists():
                print(f'  跳过（不存在）：{item}')
                continue
            if p.is_dir():
                add_dir(zf, 'home/rincy/' + item)
                for f in sorted(p.rglob('*')):
                    if f.is_dir():
                        add_dir(zf, 'home/rincy/' + f.relative_to(ROOT).as_posix())
                    elif f.is_file():
                        add(zf, f, 'home/rincy/' + f.relative_to(ROOT).as_posix())
                        n += 1
            else:
                add(zf, p, 'home/rincy/' + item)
                n += 1
    print(f'✅ {out.name}：{n} 个文件，{out.stat().st_size / 1048576:.1f} MB')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
