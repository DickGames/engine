//! Vehicle seat occupancy and control transfer. Seat 0 is the driver.

#[derive(Debug, Clone)]
pub struct Crew {
    seats: Vec<Option<u32>>,
}

impl Crew {
    pub fn new(capacity: usize) -> Self {
        Self {
            seats: vec![None; capacity],
        }
    }

    /// Board `actor`, or return their current seat if already aboard.
    pub fn board(&mut self, actor: u32) -> Option<usize> {
        if let Some(i) = self.seat(actor) {
            return Some(i);
        }
        let i = self.seats.iter().position(Option::is_none)?;
        self.seats[i] = Some(actor);
        Some(i)
    }

    pub fn leave(&mut self, actor: u32) -> bool {
        let Some(i) = self.seat(actor) else {
            return false;
        };
        self.seats[i] = None;
        if i == 0 {
            if let Some(p) = self.seats.iter().position(|s| s.is_some()) {
                self.seats[0] = self.seats[p].take();
            }
        }
        true
    }

    pub fn seat(&self, actor: u32) -> Option<usize> {
        self.seats.iter().position(|&s| s == Some(actor))
    }

    pub fn driver(&self) -> Option<u32> {
        self.seats.first().copied().flatten()
    }

    pub fn occupants(&self) -> &[Option<u32>] {
        &self.seats
    }

    /// Swap seats of two boarded actors.
    pub fn transfer(&mut self, from: u32, to: u32) -> bool {
        let (Some(a), Some(b)) = (self.seat(from), self.seat(to)) else {
            return false;
        };
        self.seats.swap(a, b);
        true
    }

    pub fn is_empty(&self) -> bool {
        self.seats.iter().all(Option::is_none)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn board_leave_and_driver_promotion() {
        let mut c = Crew::new(3);
        assert!(c.is_empty());
        assert_eq!(c.board(10), Some(0));
        assert_eq!(c.board(20), Some(1));
        assert_eq!(c.board(10), Some(0));
        assert_eq!(c.board(30), Some(2));
        assert!(c.board(40).is_none());
        assert_eq!(c.driver(), Some(10));
        assert_eq!(c.occupants(), &[Some(10), Some(20), Some(30)]);

        assert!(c.leave(10));
        assert_eq!(c.driver(), Some(20));
        assert_eq!(c.occupants(), &[Some(20), None, Some(30)]);
        assert_eq!(c.seat(30), Some(2));
        assert!(c.leave(20));
        assert_eq!(c.driver(), Some(30));
        assert!(!c.leave(99));
        assert!(c.leave(30));
        assert!(c.is_empty());
        assert_eq!(c.driver(), None);
    }

    #[test]
    fn transfer_swaps_when_both_aboard() {
        let mut c = Crew::new(3);
        c.board(1);
        c.board(2);
        c.board(3);
        assert!(c.transfer(1, 3));
        assert_eq!(c.occupants(), &[Some(3), Some(2), Some(1)]);
        assert_eq!(c.driver(), Some(3));
        assert!(!c.transfer(1, 99));
        assert!(!c.transfer(99, 2));
    }
}
