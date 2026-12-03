#include "quickjs_bridge.h"
#include "../third_party/quickjs/quickjs.h"
#include <mach/mach_time.h>
#include <stdlib.h>
#include <string.h>

struct AuroraQJS {
    JSRuntime *runtime;
    JSContext *context;
    uint64_t deadline;
    int32_t interrupted;
    AuroraDomHandler dom_handler;
    void *dom_ctx;
};

static uint64_t aurora_deadline_after(uint64_t milliseconds) {
    mach_timebase_info_data_t timebase;
    mach_timebase_info(&timebase);
    long double ticks = (long double)milliseconds * 1000000.0L
        * (long double)timebase.denom / (long double)timebase.numer;
    return mach_absolute_time() + (uint64_t)ticks;
}

/// QuickJS 在循环回边与函数调用处轮询此回调；返回非零即中断当前脚本。
static int aurora_interrupt_handler(JSRuntime *runtime, void *opaque) {
    (void)runtime;
    AuroraQJS *host = (AuroraQJS *)opaque;
    if (host == NULL || host->deadline == 0) return 0;
    if (mach_absolute_time() > host->deadline) {
        host->interrupted = 1;
        return 1;
    }
    return 0;
}

static char *aurora_copy_string(const char *text) {
    if (text == NULL) return NULL;
    size_t length = strlen(text);
    char *copy = (char *)malloc(length + 1);
    if (copy != NULL) memcpy(copy, text, length + 1);
    return copy;
}

AuroraQJS *aurora_qjs_new(uint64_t heap_limit_bytes) {
    AuroraQJS *host = (AuroraQJS *)calloc(1, sizeof(AuroraQJS));
    if (host == NULL) return NULL;
    host->runtime = JS_NewRuntime();
    if (host->runtime == NULL) {
        free(host);
        return NULL;
    }
    if (heap_limit_bytes > 0) JS_SetMemoryLimit(host->runtime, (size_t)heap_limit_bytes);
    host->context = JS_NewContext(host->runtime);
    if (host->context == NULL) {
        JS_FreeRuntime(host->runtime);
        free(host);
        return NULL;
    }
    JS_SetInterruptHandler(host->runtime, aurora_interrupt_handler, host);
    // C 回调需要从 JSContext 取回宿主指针，用于定位 dom_handler
    JS_SetContextOpaque(host->context, host);
    return host;
}

/// QuickJS 全局函数 __auroraDomOp(op, argsJson)：把同步 DOM 调用转交给 Swift 侧。
/// 运行在调用方线程（页面脚本后台队列），可安全阻塞等待内核回包。
static JSValue aurora_dom_op(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    AuroraQJS *host = (AuroraQJS *)JS_GetContextOpaque(ctx);
    if (host == NULL || host->dom_handler == NULL) {
        return JS_NewString(ctx, "{\"ok\":false,\"error\":\"dom handler not registered\"}");
    }
    const char *op = (argc > 0) ? JS_ToCString(ctx, argv[0]) : NULL;
    const char *args = (argc > 1) ? JS_ToCString(ctx, argv[1]) : NULL;
    const char *result = host->dom_handler(host->dom_ctx,
                                           op != NULL ? op : "",
                                           args != NULL ? args : "{}");
    JSValue ret;
    if (result != NULL) {
        ret = JS_NewString(ctx, result);
        free((void *)result); // Swift 侧 strdup 分配，C 侧用完释放
    } else {
        ret = JS_NewString(ctx, "{\"ok\":false,\"error\":\"dom handler returned null\"}");
    }
    if (op != NULL) JS_FreeCString(ctx, op);
    if (args != NULL) JS_FreeCString(ctx, args);
    return ret;
}

void aurora_qjs_set_dom_handler(AuroraQJS *host, AuroraDomHandler handler, void *ctx) {
    if (host == NULL || host->context == NULL) return;
    host->dom_handler = handler;
    host->dom_ctx = ctx;
    JSValue global = JS_GetGlobalObject(host->context);
    JSValue fn = JS_NewCFunction(host->context, aurora_dom_op, "__auroraDomOp", 2);
    JS_SetPropertyStr(host->context, global, "__auroraDomOp", fn);
    JS_FreeValue(host->context, global);
}

void aurora_qjs_free(AuroraQJS *host) {
    if (host == NULL) return;
    if (host->context != NULL) JS_FreeContext(host->context);
    if (host->runtime != NULL) JS_FreeRuntime(host->runtime);
    free(host);
}

int aurora_qjs_eval(AuroraQJS *host, const char *source, size_t length, uint64_t budget_ms,
                    char **value, char **error, int32_t *interrupted) {
    if (host == NULL || source == NULL || value == NULL || error == NULL) return -1;
    *value = NULL;
    *error = NULL;
    if (interrupted != NULL) *interrupted = 0;
    host->interrupted = 0;
    host->deadline = budget_ms > 0 ? aurora_deadline_after(budget_ms) : 0;
    JSValue result = JS_Eval(host->context, source, length, "<page>", JS_EVAL_TYPE_GLOBAL);
    host->deadline = 0;
    if (JS_IsException(result)) {
        JSValue exception = JS_GetException(host->context);
        const char *message = JS_ToCString(host->context, exception);
        *error = aurora_copy_string(message != NULL ? message : "unknown script error");
        if (message != NULL) JS_FreeCString(host->context, message);
        JS_FreeValue(host->context, exception);
        JS_FreeValue(host->context, result);
        if (interrupted != NULL) *interrupted = host->interrupted;
        return -1;
    }
    const char *text = JS_ToCString(host->context, result);
    *value = aurora_copy_string(text != NULL ? text : "");
    if (text != NULL) JS_FreeCString(host->context, text);
    JS_FreeValue(host->context, result);
    return 0;
}

void aurora_qjs_free_string(char *text) {
    free(text);
}

const char *aurora_qjs_version(void) {
    return CONFIG_VERSION;
}
