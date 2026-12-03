#!/usr/bin/env python3
"""生成 WPT 子集的本地 reftest 夹具。

每个用例是一对页面：test 使用目标特性排版，ref 用绝对定位色块给出唯一正确答案。
两侧都由 Aurora 自研内核渲染，因此比对不依赖外部浏览器的截图基线。
运行：python3 tests/wpt/build_fixtures.py
"""
from pathlib import Path
import json
import textwrap

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / "fixtures"

BASE = """<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<style>
html,body{margin:0;padding:0;background:#fff;font-family:-apple-system,sans-serif}
</style>
<style>__CSS__</style></head><body>__BODY__</body></html>"""


def page(css: str, body: str) -> str:
    return (BASE
            .replace("__CSS__", textwrap.dedent(css).strip())
            .replace("__BODY__", textwrap.dedent(body).strip()))


def block(x, y, w, h, color, extra=""):
    return f'<div style="position:absolute;left:{x}px;top:{y}px;width:{w}px;height:{h}px;background:{color};{extra}"></div>'


CASES = {}


def case(cid, module, css, body, ref_body, threshold=0.005, note=""):
    CASES[cid] = {
        "module": module,
        "test": page(css, body),
        "ref": page("", ref_body),
        "threshold": threshold,
        "note": note,
    }


# 1. flex 行内三个定宽子项
case(
    "flex-row-basic", "flex",
    """
    #f{display:flex;width:400px;height:60px;background:#eee}
    #f>div{width:100px;height:40px;background:#36c}
    """,
    '<div id="f"><div></div><div></div><div></div></div>',
    block(0, 0, 400, 60, "#eee") + block(0, 0, 100, 40, "#36c")
    + block(100, 0, 100, 40, "#36c") + block(200, 0, 100, 40, "#36c"),
)

# 2. justify-content: space-between
case(
    "flex-justify-between", "flex",
    """
    #f{display:flex;justify-content:space-between;width:400px;height:40px;background:#eee}
    #f>div{width:100px;height:40px;background:#36c}
    """,
    '<div id="f"><div></div><div></div><div></div></div>',
    block(0, 0, 400, 40, "#eee") + block(0, 0, 100, 40, "#36c")
    + block(150, 0, 100, 40, "#36c") + block(300, 0, 100, 40, "#36c"),
)

# 3. align-items: center
case(
    "flex-align-center", "flex",
    """
    #f{display:flex;align-items:center;width:300px;height:100px;background:#eee}
    #f>div{width:80px;height:40px;background:#36c}
    """,
    '<div id="f"><div></div></div>',
    block(0, 0, 300, 100, "#eee") + block(0, 30, 80, 40, "#36c"),
)

# 4. flex-wrap: wrap（容器 250，四个 100 宽项）
case(
    "flex-wrap", "flex",
    """
    #f{display:flex;flex-wrap:wrap;width:250px;height:120px;background:#eee}
    #f>div{width:100px;height:40px;background:#36c}
    """,
    '<div id="f"><div></div><div></div><div></div><div></div></div>',
    block(0, 0, 250, 120, "#eee")
    + block(0, 0, 100, 40, "#36c") + block(100, 0, 100, 40, "#36c")
    + block(0, 40, 100, 40, "#36c") + block(100, 40, 100, 40, "#36c"),
)

# 5. grid 2x2
case(
    "grid-2x2", "grid",
    """
    #g{display:grid;grid-template-columns:100px 100px;grid-auto-rows:40px;background:#eee;width:200px}
    #g>div{background:#36c}
    """,
    '<div id="g"><div></div><div></div><div></div><div></div></div>',
    block(0, 0, 200, 80, "#eee")
    + block(0, 0, 100, 40, "#36c") + block(100, 0, 100, 40, "#36c")
    + block(0, 40, 100, 40, "#36c") + block(100, 40, 100, 40, "#36c"),
)

# 6. grid gap
case(
    "grid-gap", "grid",
    """
    #g{display:grid;grid-template-columns:repeat(3,100px);grid-auto-rows:40px;gap:10px;width:320px;background:#eee}
    #g>div{background:#36c}
    """,
    '<div id="g"><div></div><div></div><div></div></div>',
    block(0, 0, 320, 40, "#eee")
    + block(0, 0, 100, 40, "#36c") + block(110, 0, 100, 40, "#36c") + block(220, 0, 100, 40, "#36c"),
)

# 7. 固定表格布局
case(
    "table-fixed", "table",
    """
    table{table-layout:fixed;width:300px;border-collapse:collapse}
    td{padding:0;height:40px}
    """,
    '<table><tr><td style="width:200px;background:#36c"></td>'
    '<td style="width:100px;background:#e33"></td></tr></table>',
    block(0, 0, 200, 40, "#36c") + block(200, 0, 100, 40, "#e33"),
)

# 8. float 左浮动两个块
case(
    "float-left", "float",
    """
    #a,#b{float:left;width:100px;height:40px;background:#36c}
    """,
    '<div id="a"></div><div id="b"></div>',
    block(0, 0, 100, 40, "#36c") + block(100, 0, 100, 40, "#36c"),
)

# 9. clear 清除浮动
case(
    "float-clear", "float",
    """
    #a{float:left;width:100px;height:40px;background:#36c}
    #b{clear:both;width:200px;height:20px;background:#e33}
    """,
    '<div id="a"></div><div id="b"></div>',
    block(0, 0, 100, 40, "#36c") + block(0, 40, 200, 20, "#e33"),
)

# 10. 百分比绝对定位（已知弱项）
case(
    "absolute-percent", "position",
    """
    #c{position:relative;width:400px;height:100px;background:#eee}
    #c>div{position:absolute;left:25%;top:10%;width:50%;height:50%;background:#36c}
    """,
    '<div id="c"><div></div></div>',
    block(0, 0, 400, 100, "#eee") + block(100, 10, 200, 50, "#36c"),
    threshold=0.01,
    note="百分比定位，核对包含块解析",
)

# 11. overflow: hidden 裁剪
case(
    "overflow-hidden", "overflow",
    """
    #c{width:200px;height:40px;overflow:hidden;background:#eee}
    #c>div{width:400px;height:40px;background:#36c}
    """,
    '<div id="c"><div></div></div>',
    block(0, 0, 200, 40, "#36c"),
)

# 12. box-sizing: border-box
case(
    "box-sizing-border-box", "box",
    """
    #a{box-sizing:border-box;width:120px;height:40px;padding:10px;border:5px solid #e33;background:#36c}
    """,
    '<div id="a"></div>',
    block(0, 0, 120, 40, "#36c")
    + block(0, 0, 120, 5, "#e33") + block(0, 35, 120, 5, "#e33")
    + block(0, 0, 5, 40, "#e33") + block(115, 0, 5, 40, "#e33"),
    threshold=0.01,
)

# 13. z-index 堆叠
case(
    "z-index-stacking", "position",
    """
    #a,#b{position:absolute;width:100px;height:100px}
    #a{left:0;top:0;background:#36c;z-index:2}
    #b{left:50px;top:50px;background:#e33;z-index:1}
    """,
    '<div id="a"></div><div id="b"></div>',
    # b 在 (50,50)-(150,150)，a 在 (0,0)-(100,100) 且 z-index 更高，b 只露出右侧与下侧
    block(100, 50, 50, 100, "#e33") + block(50, 100, 50, 50, "#e33") + block(0, 0, 100, 100, "#36c"),
    threshold=0.01,
)

# 14. 负外边距
case(
    "negative-margin", "box",
    """
    #a{width:100px;height:40px;background:#36c;margin-left:-20px}
    """,
    '<div id="a"></div>',
    block(-20, 0, 100, 40, "#36c"),
    threshold=0.01,
)

# 15. transform: translate（已知弱项）
case(
    "transform-translate", "transform",
    """
    #a{width:100px;height:40px;background:#36c;transform:translate(50px,20px)}
    """,
    '<div id="a"></div>',
    block(50, 20, 100, 40, "#36c"),
    threshold=0.01,
    note="若内核未实现 transform 则应为红",
)


def main():
    FIXTURES.mkdir(parents=True, exist_ok=True)
    cases = []
    for cid, data in CASES.items():
        (FIXTURES / f"{cid}.html").write_text(data["test"], encoding="utf-8")
        (FIXTURES / f"{cid}-ref.html").write_text(data["ref"], encoding="utf-8")
        cases.append({
            "id": cid,
            "module": data["module"],
            "source": "local",
            "test": f"fixtures/{cid}.html",
            "ref": f"fixtures/{cid}-ref.html",
            "threshold": data["threshold"],
            "note": data["note"],
        })
    manifest = {
        "version": 1,
        "viewport": {"width": 1280, "height": 800},
        "cases": cases,
    }
    (HERE / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"wrote {len(cases)} local cases -> {FIXTURES}")


if __name__ == "__main__":
    main()
