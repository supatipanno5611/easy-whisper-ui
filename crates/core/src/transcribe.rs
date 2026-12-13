//! whisper.cpp(whisper-rs) 호출.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

use crate::audio::SAMPLE_RATE;
use crate::error::{Error, Result};

/// 조각 안에서의 상대 시각을 가진 구간 하나.
#[derive(Debug, Clone, PartialEq)]
pub struct RawSegment {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

unsafe extern "C" fn abort_trampoline(user_data: *mut std::ffi::c_void) -> bool {
    // SAFETY: `transcribe`가 살아 있는 AtomicBool의 주소를 넘긴다.
    unsafe { &*(user_data as *const AtomicBool) }.load(Ordering::Relaxed)
}

pub struct Transcriber {
    ctx: WhisperContext,
    threads: i32,
}

/// 물리 코어 수에 가까운 값. 하이퍼스레딩까지 다 쓰면 오히려 느려진다.
pub fn default_threads() -> i32 {
    let logical = std::thread::available_parallelism().map_or(4, |n| n.get());
    (logical / 2).clamp(1, 8) as i32
}

impl Transcriber {
    pub fn load(model: &Path, threads: Option<i32>) -> Result<Self> {
        // whisper.cpp가 stderr로 쏟아내는 로그를 끈다.
        whisper_rs::install_logging_hooks();
        let ctx = WhisperContext::new_with_params(model, WhisperContextParameters::default())
            .map_err(|e| Error::ModelLoad {
                path: model.to_path_buf(),
                message: e.to_string(),
            })?;
        Ok(Self {
            ctx,
            threads: threads.unwrap_or_else(default_threads),
        })
    }

    /// `language`: "ko", "en" 같은 코드, 또는 "auto".
    /// 돌려주는 두 번째 값은 실제로 쓰인(감지된) 언어 코드.
    pub fn transcribe(
        &self,
        samples: &[f32],
        language: &str,
        cancel: &Arc<AtomicBool>,
    ) -> Result<(Vec<RawSegment>, String)> {
        // 너무 짧은 입력은 whisper.cpp가 거부하므로 무음으로 채운다.
        let min_len = (SAMPLE_RATE as usize) * 11 / 10;
        let padded;
        let samples = if samples.len() < min_len {
            let mut v = samples.to_vec();
            v.resize(min_len, 0.0);
            padded = v;
            &padded[..]
        } else {
            samples
        };

        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_n_threads(self.threads);
        params.set_language(Some(language));
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        params.set_suppress_blank(true);
        // whisper-rs 0.16의 set_abort_callback_safe는 넘긴 클로저를 잘못된 타입으로 읽어
        // 임의로 중단되는 문제가 있어, 원시 콜백에 AtomicBool 포인터를 직접 넘긴다.
        // SAFETY: `cancel`은 이 함수가 끝날 때까지 살아 있고, 콜백은 `state.full` 안에서만 불린다.
        unsafe {
            params.set_abort_callback(Some(abort_trampoline));
            params.set_abort_callback_user_data(Arc::as_ptr(cancel) as *mut std::ffi::c_void);
        }

        let whisper_err = |e: whisper_rs::WhisperError| Error::Whisper(e.to_string());
        let mut state = self.ctx.create_state().map_err(whisper_err)?;
        let outcome = state.full(params, samples);
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::Cancelled);
        }
        outcome.map_err(whisper_err)?;

        let mut segments = Vec::new();
        for seg in state.as_iter() {
            let text = seg.to_str_lossy().map_err(whisper_err)?.trim().to_string();
            if text.is_empty() {
                continue;
            }
            // whisper의 시각 단위는 1/100초.
            segments.push(RawSegment {
                start_ms: seg.start_timestamp() * 10,
                end_ms: seg.end_timestamp() * 10,
                text,
            });
        }
        let detected = whisper_rs::get_lang_str(state.full_lang_id_from_state())
            .unwrap_or(language)
            .to_string();
        Ok((segments, detected))
    }
}
