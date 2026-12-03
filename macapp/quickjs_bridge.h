#ifndef AURORA_QUICKJS_BRIDGE_H
#define AURORA_QUICKJS_BRIDGE_H

#include <stddef.h>
#include <stdint.h>

/// 原生页面脚本宿主：隐藏 QuickJS 的 JSValue 细节，只暴露字符串化结果与预算中断。
typedef struct AuroraQJS AuroraQJS;

AuroraQJS *aurora_qjs_new(uint64_t heap_limit_bytes);
void aurora_qjs_free(AuroraQJS *host);

/// 执行全局脚本；返回 0 表示成功。value/error 由宿主分配，需用 aurora_qjs_free_string 释放。
int aurora_qjs_eval(AuroraQJS *host, const char *source, size_t length, uint64_t budget_ms,
                    char **value, char **error, int32_t *interrupted);
void aurora_qjs_free_string(char *text);
const char *aurora_qjs_version(void);

/// M3-03：页面脚本同步访问内核 DOM 的原生回调。
/// op 为操作名，args 为 JSON 字符串；返回值为内核序列化的 JSON 字符串（调用方 malloc，C 侧在用后 free）。
/// 返回 NULL 视为空结果。QuickJS 全局因此暴露 __auroraDomOp(op, argsJson)。
typedef char *(*AuroraDomHandler)(void *ctx, const char *op, const char *args);
void aurora_qjs_set_dom_handler(AuroraQJS *host, AuroraDomHandler handler, void *ctx);

#endif
