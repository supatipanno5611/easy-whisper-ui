//! 스테레오 통화 녹음에서 채널별 에너지로 화자(나/상대방)를 추정한다.
//!
//! 통화 녹음 앱 가운데 일부는 내 목소리와 상대 목소리를 다른 채널에 담는다.
//! 어느 쪽이 나인지는 앱마다 다를 수 있어 **왼쪽 = 나** 로 가정하고,
//! 틀리면 [`crate::db::Db::swap_speakers`] 로 통화 단위로 뒤집는다.
//! 두 채널이 거의 같으면(모노를 둘로 복사한 파일) 추정하지 않는다.

pub const ME: &str = "me";
pub const OTHER: &str = "other";

/// 한쪽 에너지가 다른 쪽의 이 배수 이상이어야 그쪽 화자로 본다 (약 3dB).
const RATIO: f64 = 2.0;
/// 평균 제곱이 이보다 작으면 무음으로 본다.
const SILENCE: f64 = 1e-6;

fn energy(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    samples.iter().map(|&s| (s as f64) * (s as f64)).sum::<f64>() / samples.len() as f64
}

/// 조각 안의 `[start_ms, end_ms)` 구간에서 어느 쪽이 말했는지. `rate` 는 표본율.
pub fn speaker_for(
    left: &[f32],
    right: &[f32],
    rate: u32,
    start_ms: i64,
    end_ms: i64,
) -> Option<&'static str> {
    let idx = |ms: i64| ((ms.max(0) as u64 * rate as u64 / 1000) as usize).min(left.len().min(right.len()));
    let (a, b) = (idx(start_ms), idx(end_ms));
    if b <= a {
        return None;
    }
    let (l, r) = (energy(&left[a..b]), energy(&right[a..b]));
    if l.max(r) < SILENCE {
        None
    } else if l >= r * RATIO {
        Some(ME)
    } else if r >= l * RATIO {
        Some(OTHER)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(n: usize, amp: f32) -> Vec<f32> {
        (0..n).map(|i| amp * ((i as f32) * 0.3).sin()).collect()
    }

    #[test]
    fn louder_channel_wins() {
        // 0~1초: 왼쪽만, 1~2초: 오른쪽만, 2~3초: 둘 다 같게, 3~4초: 무음
        let rate = 100;
        let mut left = tone(100, 0.5);
        left.extend(tone(100, 0.01));
        left.extend(tone(100, 0.4));
        left.extend(vec![0.0; 100]);
        let mut right = tone(100, 0.01);
        right.extend(tone(100, 0.5));
        right.extend(tone(100, 0.4));
        right.extend(vec![0.0; 100]);
        assert_eq!(speaker_for(&left, &right, rate, 0, 1000), Some(ME));
        assert_eq!(speaker_for(&left, &right, rate, 1000, 2000), Some(OTHER));
        assert_eq!(speaker_for(&left, &right, rate, 2000, 3000), None);
        assert_eq!(speaker_for(&left, &right, rate, 3000, 4000), None);
        // 범위 밖·빈 구간
        assert_eq!(speaker_for(&left, &right, rate, 5000, 6000), None);
        assert_eq!(speaker_for(&left, &right, rate, 500, 500), None);
    }
}
