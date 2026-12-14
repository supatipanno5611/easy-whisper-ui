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
    /// 글자 토큰들의 확률 평균(0~1). 글자 토큰이 없으면 None.
    pub confidence: Option<f32>,
}

/// (토큰 id, 확률) 가운데 글자 토큰(id < 끝 토큰)만 골라 확률 평균을 낸다.
/// 시각·특수 토큰은 끝 토큰(EOT)보다 id가 크거나 같다.
pub fn mean_text_probability(
    tokens: impl IntoIterator<Item = (i32, f32)>,
    eot: i32,
) -> Option<f32> {
    let (sum, n) = tokens
        .into_iter()
        .filter(|(id, _)| *id < eot)
        .fold((0.0f64, 0u32), |(s, n), (_, p)| (s + p as f64, n + 1));
    (n > 0).then(|| (sum / n as f64).clamp(0.0, 1.0) as f32)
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

        let eot = self.ctx.token_eot();
        let mut segments = Vec::new();
        for seg in state.as_iter() {
            let text = seg.to_str_lossy().map_err(whisper_err)?.trim().to_string();
            if text.is_empty() {
                continue;
            }
            let confidence = mean_text_probability(
                (0..seg.n_tokens())
                    .filter_map(|i| seg.get_token(i))
                    .map(|t| (t.token_id(), t.token_probability())),
                eot,
            );
            // whisper의 시각 단위는 1/100초.
            segments.push(RawSegment {
                start_ms: seg.start_timestamp() * 10,
                end_ms: seg.end_timestamp() * 10,
                text,
                confidence,
            });
        }
        let detected = whisper_rs::get_lang_str(state.full_lang_id_from_state())
            .unwrap_or(language)
            .to_string();
        Ok((segments, detected))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confidence_ignores_special_tokens() {
        let eot = 50257;
        let tokens = [(50364, 0.1), (100, 0.9), (200, 0.7), (eot, 0.2), (50400, 0.05)];
        let p = mean_text_probability(tokens, eot).unwrap();
        assert!((p - 0.8).abs() < 1e-6);
        assert_eq!(mean_text_probability([(50364, 0.5)], eot), None);
    }
}
