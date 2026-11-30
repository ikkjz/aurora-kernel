#!/bin/bash
# 编译 Aurora C++ 内核为 WebAssembly。
#
# 优先使用 emsdk 自带的 clang + wasm-ld 直接产出纯 wasm（无 JS 胶水、无 wasi 依赖）；
# 找不到工具链时安静退出，构建流程继续，运行时由 JS 引擎回退，不影响可用性。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$ROOT/assets"
OUT="$OUT_DIR/kernel.wasm"
BUILD="$ROOT/kernel/build"

# 依次探测：显式 EMSDK 环境变量 -> 项目内 -> /tmp -> 用户目录
find_emsdk() {
  for dir in "${EMSDK:-}" "$ROOT/third_party/emsdk" /tmp/emsdk "$HOME/emsdk"; do
    if [ -n "${dir:-}" ] && [ -x "$dir/upstream/bin/clang++" ] && [ -x "$dir/upstream/bin/wasm-ld" ]; then
      echo "$dir"
      return 0
    fi
  done
  return 1
}

# Zig 自带 wasm 后端，体积远小于 emsdk（约 300MB），作为轻量替代
find_zig() {
  for dir in "${ZIG_DIR:-}" /tmp/zig-macos-x86_64-0.13.0 /tmp/zig-macos-aarch64-0.13.0 "$HOME/zig"; do
    if [ -n "${dir:-}" ] && [ -x "$dir/zig" ]; then
      echo "$dir/zig"
      return 0
    fi
  done
  if command -v zig >/dev/null 2>&1; then
    command -v zig
    return 0
  fi
  # PyPI 的 ziglang 包（国内可用清华镜像安装：pip install ziglang）
  for py in python3 python; do
    if command -v "$py" >/dev/null 2>&1; then
      p=$("$py" -c 'import os,ziglang;print(os.path.join(os.path.dirname(ziglang.__file__),"zig"))' 2>/dev/null || true)
      if [ -n "$p" ] && [ -x "$p" ]; then
        echo "$p"
        return 0
      fi
    fi
  done
  return 1
}

EXPORTS=(
  --export=aurora_kernel_version
  --export=aurora_self_check
  --export=aurora_layout
  --export=aurora_layout_ready
  --export=aurora_record_display_list
  --export=aurora_paint_ready
  --export=aurora_paint_debug_stage
  --export=aurora_css_ready
  --export=aurora_css_capabilities
  --export=aurora_css_parse
  --export=aurora_css_parse_declarations
  --export=aurora_mem_base
  --export=aurora_media_ready
  --export=aurora_media_matches
  --export=aurora_selector_ready
  --export=aurora_selector_parse
  --export=aurora_match_ready
  --export=aurora_selector_matches
  --export=aurora_style_ready
  --export=aurora_style_cascade
  --export=aurora_layout_tree
  --export=aurora_layout_tree_ready
  --export=aurora_layout_inline
  --export=aurora_layout_inline_ready
  --export=aurora_layout_flex
  --export=aurora_layout_flex_ready
  --export=aurora_layout_full
  --export=aurora_layout_full_ready
)

if ZIG_BIN="$(find_zig)"; then
  mkdir -p "$OUT_DIR"
  "$ZIG_BIN" c++ -target wasm32-freestanding -O3 -std=c++17 \
    -fno-exceptions -fno-rtti -nostdlib \
    -Wl,--no-entry -Wl,--strip-all \
    "${EXPORTS[@]/#/-Wl,}" \
    -I"$ROOT/kernel/include" \
    -o "$OUT" "$ROOT"/kernel/src/*.cpp
  echo "built wasm (zig): $OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
  exit 0
fi

if ! EMSDK_DIR="$(find_emsdk)"; then
  echo "跳过 wasm 编译：未找到 zig 或 emsdk（运行时会自动回退 JS 引擎）"
  exit 0
fi

CC="$EMSDK_DIR/upstream/bin/clang++"
LD="$EMSDK_DIR/upstream/bin/wasm-ld"
mkdir -p "$BUILD" "$OUT_DIR"

# 无 libc / 无异常 / 无 RTTI：纯计算，产物最小
for src in "$ROOT"/kernel/src/*.cpp; do
  obj="$BUILD/$(basename "$src" .cpp).o"
  "$CC" --target=wasm32 -O3 -std=c++17 -fno-exceptions -fno-rtti \
    -I"$ROOT/kernel/include" -c "$src" -o "$obj"
done

"$LD" -O3 --no-entry --strip-all \
  "${EXPORTS[@]}" "$BUILD"/*.o -o "$OUT"

echo "built wasm: $OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
