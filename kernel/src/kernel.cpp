// Aurora 内核 P0 骨架：建立 ABI 与握手，不参与实际渲染。
//
// 这一阶段的目标只有两个：
// 1. wasm 能编译、能加载、能调用，并且 JS 侧能校验 ABI；
// 2. 布局与绘制仍未迁移（返回 0），JS 引擎照常工作，页面零回归。
//
// 后续迁移顺序：CSS 解析/选择器 -> 布局 -> 绘制指令。

#include "aurora_kernel.h"

extern "C" {

int aurora_kernel_version(void) {
  return (int)AURORA_ABI_VERSION;
}

uint32_t aurora_self_check(void) {
  // 让 JS 侧确认两端看到的 POD 布局完全一致
  return ((uint32_t)sizeof(AuroraNode) << 20) |
         ((uint32_t)sizeof(AuroraBox) << 10) |
         (uint32_t)sizeof(AuroraDisplayOp);
}

uint32_t aurora_layout(const AuroraLayoutInput* input,
                       AuroraBox* outBoxes,
                       uint32_t outCapacity) {
  // P0 未实现布局：明确返回 0，由 JS 使用自带布局引擎
  (void)input;
  (void)outBoxes;
  (void)outCapacity;
  return 0;
}

int aurora_layout_ready(void) {
  // P0 骨架：布局尚未迁移，JS 侧据此继续使用自带布局
  return 0;
}

uint32_t aurora_record_display_list(const AuroraLayoutInput* input,
                                    const AuroraBox* boxes,
                                    uint32_t boxCount,
                                    AuroraDisplayOp* outOps,
                                    uint32_t outCapacity) {
  (void)input;
  (void)boxes;
  (void)boxCount;
  (void)outOps;
  (void)outCapacity;
  return 0;
}

} // extern "C"
