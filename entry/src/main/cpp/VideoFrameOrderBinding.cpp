#include "VideoFrameOrderBinding.h"
#include "HevcStream.h"

#include <chrono>
#include <cstring>
#include <exception>
#include <memory>

namespace {
constexpr napi_type_tag FrameOrderTag{0xa4ea7c02718cf8b5ULL, 0xb268e4b9a3c91facULL};

int64_t NowMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();
}

napi_value Fail(napi_env env, const char *message) {
    napi_throw_error(env, nullptr, message);
    return nullptr;
}

neo::HevcStream *GetStream(napi_env env, napi_value receiver) {
    bool tagged = false;
    void *instance = nullptr;
    if (napi_check_object_type_tag(env, receiver, &FrameOrderTag, &tagged) != napi_ok || !tagged ||
        napi_unwrap(env, receiver, &instance) != napi_ok || !instance) {
        napi_throw_type_error(env, nullptr, "Expected a video frame order instance");
        return nullptr;
    }
    return static_cast<neo::HevcStream *>(instance);
}

napi_value MakeResult(napi_env env, const std::vector<neo::AccessUnit> &units, int64_t delayMs) {
    napi_value result, frames, delay;
    if (napi_create_object(env, &result) != napi_ok ||
        napi_create_array_with_length(env, units.size(), &frames) != napi_ok ||
        napi_create_int64(env, delayMs, &delay) != napi_ok) {
        return Fail(env, "Could not create video frame order result");
    }
    for (size_t i = 0; i < units.size(); ++i) {
        const auto &bytes = units[i].bytes;
        napi_value buffer;
        void *dest = nullptr;
        if (napi_create_arraybuffer(env, bytes.size(), &dest, &buffer) != napi_ok) {
            return Fail(env, "Could not allocate ordered video frame");
        }
        if (!bytes.empty()) {
            std::memcpy(dest, bytes.data(), bytes.size());
        }
        if (napi_set_element(env, frames, static_cast<uint32_t>(i), buffer) != napi_ok) {
            return Fail(env, "Could not return ordered video frame");
        }
    }
    if (napi_set_named_property(env, result, "frames", frames) != napi_ok ||
        napi_set_named_property(env, result, "delayMs", delay) != napi_ok) {
        return Fail(env, "Could not return video frame order result");
    }
    return result;
}

napi_value Push(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value frame, receiver;
    if (napi_get_cb_info(env, info, &argc, &frame, &receiver, nullptr) != napi_ok) {
        return Fail(env, "Could not read video frame arguments");
    }
    auto *stream = GetStream(env, receiver);
    if (!stream) return nullptr;

    napi_typedarray_type type;
    size_t length = 0;
    void *data = nullptr;
    if (argc != 1 || napi_get_typedarray_info(env, frame, &type, &length, &data, nullptr, nullptr) != napi_ok ||
        type != napi_uint8_array || (length && !data)) {
        napi_throw_type_error(env, nullptr, "Expected a Uint8Array video frame");
        return nullptr;
    }
    try {
        neo::Bytes payload;
        if (length) {
            // Node-API returns the start of the typed-array view, including its byteOffset.
            const auto *first = static_cast<const uint8_t *>(data);
            payload.assign(first, first + length);
        }
        const auto now = NowMs();
        const auto frames = stream->Feed(payload, now);
        return MakeResult(env, frames, stream->PendingDelayMs(now));
    } catch (const std::exception &) {
        return Fail(env, "Could not process video frame");
    }
}

napi_value Drain(napi_env env, napi_callback_info info) {
    napi_value receiver;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &receiver, nullptr) != napi_ok) {
        return Fail(env, "Could not read video frame order receiver");
    }
    auto *stream = GetStream(env, receiver);
    if (!stream) return nullptr;
    try {
        const auto now = NowMs();
        const auto frames = stream->Drain(now);
        return MakeResult(env, frames, stream->PendingDelayMs(now));
    } catch (const std::exception &) {
        return Fail(env, "Could not drain video frames");
    }
}
} // namespace

napi_value CreateVideoFrameOrder(napi_env env, napi_callback_info) {
    napi_value obj;
    const napi_property_descriptor methods[] = {
        {"push", nullptr, Push, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"drain", nullptr, Drain, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_create_object(env, &obj) != napi_ok ||
        napi_type_tag_object(env, obj, &FrameOrderTag) != napi_ok ||
        napi_define_properties(env, obj, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        return Fail(env, "Could not create video frame order instance");
    }
    try {
        auto stream = std::make_unique<neo::HevcStream>(neo::ParameterMode::PreserveInput);
        auto finalize = [](napi_env, void *ptr, void *) { delete static_cast<neo::HevcStream *>(ptr); };
        if (napi_wrap(env, obj, stream.get(), finalize, nullptr, nullptr) != napi_ok) {
            return Fail(env, "Could not attach video frame order instance");
        }
        stream.release(); // The wrapped JS object now owns the stream.
        return obj;
    } catch (const std::exception &) {
        return Fail(env, "Could not initialize video frame order instance");
    }
}
