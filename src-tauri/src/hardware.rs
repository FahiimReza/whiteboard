/// Number of layers to offload to GPU. The Vulkan/CUDA builds fall back to
/// CPU for layers that don't fit, so 99 (offload everything) is a safe
/// default; override with the WHITEBOARD_NGL env var or Settings.
pub fn choose_ngl() -> i32 {
    std::env::var("WHITEBOARD_NGL")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(99)
}
