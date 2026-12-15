//! Hand targets relative to the carried pose, in the actor's sagittal plane.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ThrowStyle {
    Chest,
    Underhand,
    Overhand,
}

impl ThrowStyle {
    /// Forward and vertical displacement (metres), then torso dip (metres).
    /// Phase 0 is the grip, 1 releases the body, 2 ends the follow-through.
    /// The release point is independent of effort so aiming stays stable.
    pub fn sample(self, phase: f32, effort: f32, depth: f32, dip: f32) -> [f32; 3] {
        let ease = |v: f32| {
            let t = v.clamp(0., 1.);
            t * t * (3. - 2. * t)
        };
        let strength = effort.clamp(0., 1.);
        if self == Self::Overhand {
            // Curl the forearm towards the shoulder, then extend and drop.
            // Keep the hand in front of the shoulder throughout the lift.
            let up = ease(phase / 0.58);
            let drive = ease((phase - 0.58) / 0.42);
            let follow = ease((phase - 1.) / 0.52);
            let curl = up - drive;
            return [
                0.115 * up + 0.155 * drive + 0.045 * follow,
                (0.50 + 0.14 * strength) * curl + 0.255 * drive - 0.13 * follow,
                dip * (0.14 * curl + 0.32 * drive) * (1. - ease(phase - 1.)),
            ];
        }
        let pull = ease(phase / 0.62) - ease((phase - 0.62) / 0.38);
        let front = self == Self::Chest;
        [
            -depth * pull * if front { 0.42 } else { 0.75 },
            depth * pull * if front { -0.57 } else { 0.28 },
            dip * pull,
        ]
    }
}

#[test]
fn overhand_descends_to_a_fixed_release() {
    for effort in [0.1, 0.6, 1.] {
        let at = |t| ThrowStyle::Overhand.sample(t, effort, 0.3, 0.22);
        assert_eq!(at(0.), [0.; 3]);
        assert!(at(0.58)[1] > at(1.)[1] + 0.24);
        assert!(at(0.58)[0] < at(1.)[0] && at(1.4)[1] < at(1.)[1]);
        assert!((at(1.)[0] - 0.27).abs() < 0.0001 && (at(1.)[1] - 0.255).abs() < 0.0001);
        for style in [ThrowStyle::Chest, ThrowStyle::Underhand] {
            assert_eq!(style.sample(1., effort, 0.2, 0.1), [0.; 3]);
        }
    }
}
