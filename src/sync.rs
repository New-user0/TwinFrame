// Shared by the packaged WebAssembly module and the native test suite.
// All clock values are milliseconds. Playback positions are in seconds.
use std::cell::RefCell;

#[derive(Default)]
struct Clock {
    samples: Vec<(f64, f64)>,
}
thread_local! {static CLOCK:RefCell<Clock>=RefCell::new(Clock::default());}
#[no_mangle]
pub extern "C" fn reset() {
    CLOCK.with(|c| c.borrow_mut().samples.clear());
}
#[no_mangle]
pub extern "C" fn measure(sent: f64, received: f64, host: f64) -> f64 {
    CLOCK.with(|c| {
        let mut clock = c.borrow_mut();
        let samples = &mut clock.samples;
        let rtt = received - sent;
        let offset = host - (sent + received) * 0.5;
        if (0.0..=5000.0).contains(&rtt) && offset.is_finite() {
            if samples
                .last()
                .is_some_and(|(_, old)| (old - offset).abs() > 5000.)
            {
                samples.clear();
            }
            if samples.len() == 8 {
                samples.remove(0);
            }
            samples.push((rtt, offset));
        }
        // Prefer the least congested samples. Average up to three near the best RTT.
        let mut ranked = samples.clone();
        ranked.sort_by(|a, b| a.0.total_cmp(&b.0));
        let Some(&(best, _)) = ranked.first() else {
            return f64::NAN;
        };
        let mut sum = 0.;
        let mut n = 0.;
        for &(delay, delta) in ranked.iter().take(3) {
            if delay <= best + 15. {
                sum += delta;
                n += 1.;
            }
        }
        sum / n
    })
}
#[no_mangle]
pub extern "C" fn local_time(at: f64, host: f64, arrival: f64, offset: f64) -> f64 {
    let fallback = arrival + (at - host).clamp(0., 1000.);
    if !offset.is_finite() || (host - offset - arrival).abs() > 5000. {
        fallback
    } else {
        at - offset
    }
}
#[no_mangle]
pub extern "C" fn project(position: f64, rate: f64, elapsed: f64) -> f64 {
    position + rate * elapsed.max(0.) / 1000.
}
// Zero requests a seek. Modest errors on rate-capable players can be
// absorbed over several seconds without skipping video frames.
#[no_mangle]
pub extern "C" fn correction(delta: f64, rate: f64, playing: bool, soft: bool) -> f64 {
    let error = delta.abs();
    if error > if playing { 0.8 } else { 0.25 } {
        return 0.;
    }
    if !playing || !soft || error < 0.1 || !(0.5..=2.0).contains(&rate) {
        return rate;
    }
    let adjustment = if error < 0.3 { 0.018 } else { 0.045 };
    rate * (1. + adjustment * delta.signum())
}
// Protected players must use platform controls. Pause before a stationary
// seek and complete the seek before resuming a running room.
#[no_mangle]
pub extern "C" fn player_command(delta: f64, running: bool, paused: bool) -> u32 {
    if !running && !paused {
        1
    } else if delta.abs() > if running { 1.0 } else { 0.8 } {
        2
    } else if running && paused {
        3
    } else {
        0
    }
}
#[no_mangle]
pub extern "C" fn step_button(delta: f64) -> bool {
    (8.0..=12.0).contains(&delta) || (-15.0..=-8.0).contains(&delta)
}
// Quality reflects network responsiveness. Drift is a separate player measurement.
#[no_mangle]
pub extern "C" fn quality(rtt: i32, jitter: i32) -> i32 {
    if rtt < 0 || jitter < 0 {
        0
    } else if rtt <= 90 && jitter <= 20 {
        3
    } else if rtt <= 230 && jitter <= 60 {
        2
    } else {
        1
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn link_grades() {
        assert_eq!(quality(0, -1), 0);
        assert_eq!(quality(80, 18), 3);
        assert_eq!(quality(157, 24), 2);
        assert_eq!(quality(44, 110), 1);
    }
    #[test]
    fn netflix_step_and_order() {
        assert!(step_button(-12.24));
        assert!(!step_button(-4.88));
        assert_eq!(player_command(12.24, false, false), 1);
        assert_eq!(player_command(12.24, false, true), 2);
        assert_eq!(player_command(0.23, false, true), 0);
        assert_eq!(player_command(0.23, true, true), 3);
    }
    #[test]
    fn offset_and_stalls() {
        reset();
        assert_eq!(measure(100., 180., 1140.), 1000.);
        assert_eq!(measure(200., 650., 1230.), 1000.);
        assert_eq!(local_time(1400., 1300., 340., 1000.), 400.);
        assert_eq!(project(20., 1., -60.), 20.);
        assert!((project(20., 1., 70.) - 20.07).abs() < 1e-8);
    }
    #[test]
    fn smooth_recovery() {
        assert_eq!(correction(0.09, 1., true, true), 1.);
        assert_eq!(correction(-0.3, 1., true, true), 0.955);
        assert_eq!(correction(0.81, 1., true, true), 0.);
        assert_eq!(correction(0.4, 1., true, false), 1.);
        let mut gap = 0.55;
        for _ in 0..20 {
            gap -= correction(gap, 1., true, true) - 1.;
        }
        assert!(gap.abs() < 0.1);
    }
}
