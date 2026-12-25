//! When fingers touch and leave the trackpad, for swipes on the list's
//! rows. Browsers don't report the lift (wheel events just stop, the same
//! as fingers held still), so the web side couldn't tell "let go" from
//! "holding": an armed swipe acted while still held. macOS knows: each
//! scroll event carries a phase. A local monitor (this app's events only,
//! passed on untouched) reads it and tells the window.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_specta::Event;

/// Fingers touched (`true`) or left (`false`) the trackpad while
/// scrolling. Never sent for a mouse wheel, which has no phases.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct TrackpadEvent {
    pub touching: bool,
}

/// What to tell the window about a scroll event of this phase, given what
/// it was last told.
///
/// A swipe's first event (`Began`) can go missing, as it may when the
/// window has only just come to the front. The rest of the swipe is
/// ignored unless the window knows fingers are down, so any later event
/// they make says it too. Coasting after a lift has no phase.
#[cfg(target_os = "macos")]
fn report(told: bool, phase: objc2_app_kit::NSEventPhase) -> Option<bool> {
    use objc2_app_kit::NSEventPhase as Phase;

    if phase.intersects(Phase::Ended | Phase::Cancelled) {
        Some(false)
    } else if phase.contains(Phase::Began)
        || (!told && phase.intersects(Phase::Changed | Phase::Stationary))
    {
        Some(true)
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
pub fn watch(app: &AppHandle) {
    use std::cell::Cell;
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventPhase};
    use tauri::Manager;

    let app = app.clone();
    let told = Cell::new(false);
    let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit hands the monitor a valid event for this call.
        let phase = unsafe { event.as_ref() }.phase();
        if let Some(touching) = report(told.get(), phase) {
            told.set(touching);
            if touching && !phase.contains(NSEventPhase::Began) {
                // Shows in a bug report whether this really happens.
                if let Some(state) = app.try_state::<crate::AppState>() {
                    state.sync_log.write(
                        mail_core::model::AccountId(0),
                        "Trackpad: a swipe's first event was missing",
                    );
                }
            }
            let _ = TrackpadEvent { touching }.emit(&app);
        }
        // Passed on unchanged: the page still gets its wheel events.
        event.as_ptr()
    });
    // SAFETY: the handler returns the event it was given. The monitor
    // lives as long as the app, so it's never removed.
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::ScrollWheel, &handler)
    };
    std::mem::forget(monitor);
}

#[cfg(not(target_os = "macos"))]
pub fn watch(_app: &AppHandle) {}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::report;
    use objc2_app_kit::NSEventPhase as Phase;

    /// What the window is told over a run of events.
    fn told(phases: &[Phase]) -> Vec<bool> {
        let mut last = false;
        phases
            .iter()
            .filter_map(|p| report(last, *p).inspect(|now| last = *now))
            .collect()
    }

    #[test]
    fn a_swipe_says_once_that_fingers_are_down_and_once_that_they_lifted() {
        let swipe = [
            Phase::MayBegin,
            Phase::Began,
            Phase::Changed,
            Phase::Changed,
            Phase::Ended,
        ];
        assert_eq!(told(&swipe), [true, false]);
    }

    #[test]
    fn a_swipe_whose_first_event_is_missing_still_says_fingers_are_down() {
        assert_eq!(
            told(&[Phase::Stationary, Phase::Changed, Phase::Ended]),
            [true, false]
        );
        assert_eq!(
            told(&[Phase::Changed, Phase::Changed, Phase::Ended]),
            [true, false]
        );
        assert_eq!(
            told(&[Phase::Cancelled, Phase::Changed, Phase::Ended]),
            [false, true, false]
        );
    }

    /// Coasting must not start a swipe on the row that moved under the
    /// pointer (2026-10-19).
    #[test]
    fn coasting_and_a_mouse_wheel_say_nothing() {
        let coasting = Phase::empty();
        assert_eq!(
            told(&[Phase::Began, Phase::Ended, coasting, coasting]),
            [true, false]
        );
        assert_eq!(told(&[coasting]), Vec::<bool>::new());
    }
}
