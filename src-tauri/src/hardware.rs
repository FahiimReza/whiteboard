//! Hardware measurement (Stage 1): physical RAM, logical cores, and the
//! primary discrete GPU's VRAM facts, plus the measured-defaults estimator
//! that picks ngl/ctx/threads for a model file of a given size.
//!
//! All queries are best-effort: on any failure the estimator falls back to
//! the historical static defaults (ngl 99 via WHITEBOARD_NGL, ctx 8192).

use serde::Serialize;

/// Number of layers to offload to GPU. The Vulkan/CUDA builds fall back to
/// CPU for layers that don't fit, so 99 (offload everything) is a safe
/// default; override with the WHITEBOARD_NGL env var or Settings.
pub fn choose_ngl() -> i32 {
    std::env::var("WHITEBOARD_NGL")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(99)
}

#[derive(Debug, Clone, Serialize)]
pub struct HardwareSnapshot {
    /// Total physical RAM bytes.
    pub ram_bytes: u64,
    /// Free physical RAM bytes.
    pub ram_free_bytes: u64,
    pub logical_cores: u32,
    /// Primary discrete GPU description, when DXGI can enumerate one.
    pub gpu_name: Option<String>,
    /// Dedicated VRAM bytes of the primary discrete GPU (None if unknown).
    pub gpu_vram_bytes: Option<u64>,
}

#[cfg(windows)]
#[repr(C)]
struct MemoryStatusEx {
    dw_length: u32,
    dw_memory_load: u32,
    ull_total_phys: u64,
    ull_avail_phys: u64,
    ull_total_page_file: u64,
    ull_avail_page_file: u64,
    ull_total_virtual: u64,
    ull_avail_virtual: u64,
    ull_avail_extended_virtual: u64,
}

#[cfg(windows)]
pub fn ram_bytes() -> (u64, u64) {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut st = MemoryStatusEx {
        dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
        dw_memory_load: 0,
        ull_total_phys: 0,
        ull_avail_phys: 0,
        ull_total_page_file: 0,
        ull_avail_page_file: 0,
        ull_total_virtual: 0,
        ull_avail_virtual: 0,
        ull_avail_extended_virtual: 0,
    };
    let ok = unsafe { GlobalMemoryStatusEx(&mut st) };
    if ok == 0 {
        (0, 0)
    } else {
        (st.ull_total_phys, st.ull_avail_phys)
    }
}

#[cfg(not(windows))]
pub fn ram_bytes() -> (u64, u64) {
    (0, 0)
}

pub fn logical_cores() -> u32 {
    std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(0)
}

/// Enumerate discrete GPUs via DXGI (`CreateDXGIFactory1` + adapter
/// `GetDesc1`), hand-rolled FFI against dxgi.dll — no extra crates.
/// Returns (name, dedicated VRAM bytes) for the adapter with the most
/// dedicated video memory that is not a software/virtual adapter.
#[cfg(windows)]
pub fn primary_gpu() -> Option<(String, u64)> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    #[repr(C)]
    struct DxgiAdapterDesc1 {
        description: [u16; 128],
        vendor_id: u32,
        device_id: u32,
        subsys_id: u32,
        revision: u32,
        dedicated_video_memory: usize,
        dedicated_system_memory: usize,
        shared_system_memory: usize,
        adapter_luid: u64,
        flags: u32,
    }

    type Hresult = i32;
    #[link(name = "dxgi")]
    unsafe extern "system" {
        fn CreateDXGIFactory1(riid: *const u8, pp_factory: *mut *mut std::ffi::c_void) -> Hresult;
    }
    // IID_IDXGIFactory1 = {7b7166ec-21c7-44ae-b21a-c9ae321ae369}
    const IID_FACTORY1: [u8; 16] = [
        0xec, 0x66, 0x71, 0x7b, 0xc7, 0x21, 0xae, 0x44, 0xb2, 0x1a, 0xc9, 0xae, 0x32, 0x1a, 0xe3, 0x69,
    ];
    // Vtable slots (IUnknown=3, IDXGIObject=5 more, IDXGIFactory adds 5,
    // IDXGIFactory1 adds 1): EnumAdapters1 is factory slot 3+5+4 = 12.
    const FACTORY_ENUM_ADAPTERS1_SLOT: usize = 12;
    // IDXGIAdapter1::GetDesc1: IUnknown 3 + IDXGIObject 5 + IDXGIAdapter 3 = slot 11.
    const ADAPTER1_GET_DESC1_SLOT: usize = 11;

    unsafe fn vcall<T>(obj: *mut std::ffi::c_void, slot: usize, arg: *mut T) -> Hresult {
        unsafe {
            let vtable = *(obj as *mut *mut *const std::ffi::c_void);
            let fn_ptr = *vtable.add(slot);
            let func: unsafe extern "system" fn(*mut std::ffi::c_void, *mut T) -> Hresult =
                std::mem::transmute(fn_ptr);
            func(obj, arg)
        }
    }

    unsafe {
        let mut factory: *mut std::ffi::c_void = std::ptr::null_mut();
        if CreateDXGIFactory1(IID_FACTORY1.as_ptr(), &mut factory) != 0 || factory.is_null() {
            return None;
        }
        let mut best: Option<(String, u64)> = None;
        for i in 0..16u32 {
            let mut adapter: *mut std::ffi::c_void = std::ptr::null_mut();
            // EnumAdapters1 signature: (this, AdapterIndex, ppAdapter)
            let vtable = *(factory as *mut *mut *const std::ffi::c_void);
            let fn_ptr = *vtable.add(FACTORY_ENUM_ADAPTERS1_SLOT);
            let enum_fn: unsafe extern "system" fn(
                *mut std::ffi::c_void,
                u32,
                *mut *mut std::ffi::c_void,
            ) -> Hresult = std::mem::transmute(fn_ptr);
            if enum_fn(factory, i, &mut adapter) != 0 || adapter.is_null() {
                break;
            }
            let mut desc = DxgiAdapterDesc1 {
                description: [0; 128],
                vendor_id: 0,
                device_id: 0,
                subsys_id: 0,
                revision: 0,
                dedicated_video_memory: 0,
                dedicated_system_memory: 0,
                shared_system_memory: 0,
                adapter_luid: 0,
                flags: 0,
            };
            let hr = vcall(adapter, ADAPTER1_GET_DESC1_SLOT, &mut desc);
            // Release adapter (IUnknown slot 2).
            let avtable = *(adapter as *mut *mut *const std::ffi::c_void);
            let rel: unsafe extern "system" fn(*mut std::ffi::c_void) -> u32 =
                std::mem::transmute(*avtable.add(2));
            rel(adapter);
            if hr != 0 {
                continue;
            }
            // DXGI_ADAPTER_FLAG_SOFTWARE = 0x2 (WARP/basic render drivers).
            if desc.flags & 0x2 != 0 {
                continue;
            }
            let name = OsString::from_wide(
                &desc.description[..desc.description.iter().position(|c| *c == 0).unwrap_or(128)],
            )
            .to_string_lossy()
            .trim()
            .to_string();
            let vram = desc.dedicated_video_memory as u64;
            if best.as_ref().map(|(_, v)| vram > *v).unwrap_or(true) && !name.is_empty() {
                best = Some((name, vram));
            }
        }
        // Release factory (IUnknown slot 2).
        let fvtable = *(factory as *mut *mut *const std::ffi::c_void);
        let frel: unsafe extern "system" fn(*mut std::ffi::c_void) -> u32 =
            std::mem::transmute(*fvtable.add(2));
        frel(factory);
        best
    }
}

#[cfg(not(windows))]
pub fn primary_gpu() -> Option<(String, u64)> {
    None
}

pub fn snapshot() -> HardwareSnapshot {
    let (total, free) = ram_bytes();
    let gpu = primary_gpu();
    HardwareSnapshot {
        ram_bytes: total,
        ram_free_bytes: free,
        logical_cores: logical_cores(),
        gpu_name: gpu.as_ref().map(|(n, _)| n.clone()),
        gpu_vram_bytes: gpu.map(|(_, v)| v),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RecommendedDefaults {
    pub ngl: i32,
    pub ctx: i32,
    pub threads: i32,
    /// Human-readable justification shown in the UI.
    pub note: String,
}

/// Estimate the memory a GGUF needs resident: weights ~ file size, plus KV
/// cache ~64 MB per 1k context tokens scaled by model size class, plus the
/// vision projector (already counted when mmproj bytes are added by caller).
pub fn estimate_need_bytes(model_bytes: u64, mmproj_bytes: u64, ctx: i32) -> u64 {
    let weights = model_bytes.saturating_add(mmproj_bytes);
    let kv_per_1k: u64 = if model_bytes > 4_000_000_000 {
        96 * 1024 * 1024
    } else if model_bytes > 1_500_000_000 {
        64 * 1024 * 1024
    } else {
        40 * 1024 * 1024
    };
    let kv = kv_per_1k.saturating_mul((ctx.max(512) as u64) / 1024);
    let overhead = 512 * 1024 * 1024;
    weights.saturating_add(kv).saturating_add(overhead)
}

/// Measured defaults for a model on this machine (plan §1.3):
/// - ngl 99 when estimated need fits VRAM (with 15% headroom), else 0 with a
///   plain warning (partial layers are a Stage-2 calibration spike, not a
///   guess here — the watchdog already falls back ngl→0 on start failure);
/// - ctx 8192 default (32k for small models ≤2 GB);
/// - threads = physical-class cores when known (logical - 2, min 4), else 0.
pub fn recommend_defaults(model_bytes: u64, mmproj_bytes: u64, hw: &HardwareSnapshot) -> RecommendedDefaults {
    let ctx: i32 = if model_bytes <= 2_000_000_000 { 32768 } else { 8192 };
    let need = estimate_need_bytes(model_bytes, mmproj_bytes, ctx);
    let threads: i32 = if hw.logical_cores >= 6 {
        (hw.logical_cores as i32 - 2).max(4)
    } else {
        0
    };
    let (ngl, note) = match hw.gpu_vram_bytes {
        Some(vram) if vram >= need.saturating_mul(115) / 100 => (
            99,
            format!(
                "Full GPU offload: estimated need {:.1} GB fits {} VRAM ({:.1} GB).",
                need as f64 / 1e9,
                hw.gpu_name.as_deref().unwrap_or("GPU"),
                vram as f64 / 1e9
            ),
        ),
        Some(vram) => (
            0,
            format!(
                "Warning: estimated need {:.1} GB exceeds {} VRAM ({:.1} GB), so this starts on CPU (ngl 0). Lower the context size or pick a smaller model.",
                need as f64 / 1e9,
                hw.gpu_name.as_deref().unwrap_or("GPU"),
                vram as f64 / 1e9
            ),
        ),
        None => (
            choose_ngl(),
            "No discrete GPU detected; using the default layer count (the watchdog falls back to CPU if GPU offload fails to start).".to_string(),
        ),
    };
    RecommendedDefaults { ngl, ctx, threads, note }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimator_full_offload_when_fits() {
        let hw = HardwareSnapshot {
            ram_bytes: 16_000_000_000,
            ram_free_bytes: 8_000_000_000,
            logical_cores: 20,
            gpu_name: Some("RTX 3060".into()),
            gpu_vram_bytes: Some(12_000_000_000),
        };
        let r = recommend_defaults(7_600_000_000, 629_000_000, &hw);
        assert_eq!(r.ngl, 99);
        assert_eq!(r.ctx, 8192);
        assert_eq!(r.threads, 18);
    }

    #[test]
    fn estimator_cpu_when_vram_too_small() {
        let hw = HardwareSnapshot {
            ram_bytes: 16_000_000_000,
            ram_free_bytes: 8_000_000_000,
            logical_cores: 8,
            gpu_name: Some("Small GPU".into()),
            gpu_vram_bytes: Some(2_000_000_000),
        };
        let r = recommend_defaults(7_600_000_000, 629_000_000, &hw);
        assert_eq!(r.ngl, 0);
        assert!(r.note.contains("exceeds"));
        assert_eq!(r.ctx, 8192);
    }

    #[test]
    fn estimator_small_model_gets_32k_ctx() {
        let hw = HardwareSnapshot {
            ram_bytes: 16_000_000_000,
            ram_free_bytes: 8_000_000_000,
            logical_cores: 4,
            gpu_name: None,
            gpu_vram_bytes: None,
        };
        let r = recommend_defaults(1_200_000_000, 366_000_000, &hw);
        assert_eq!(r.ctx, 32768);
        assert_eq!(r.threads, 0);
    }

    #[test]
    fn live_hardware_is_sane_on_this_machine() {
        let hw = snapshot();
        assert!(hw.ram_bytes > 2_000_000_000, "RAM total implausible: {}", hw.ram_bytes);
        assert!(hw.logical_cores >= 2, "cores implausible: {}", hw.logical_cores);
        if let Some(vram) = hw.gpu_vram_bytes {
            assert!(vram > 100_000_000, "VRAM implausibly small: {vram}");
            assert!(hw.gpu_name.as_deref().unwrap_or("").len() > 2);
        }
    }
}
