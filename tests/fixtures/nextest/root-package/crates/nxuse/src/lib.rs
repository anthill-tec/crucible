pub fn halve_plus_one(n: u32) -> u32 {
    nxroot::halve(n) + 1
}

#[cfg(test)]
mod tests {
    #[test]
    fn nxuse_halves_plus_one() {
        assert_eq!(super::halve_plus_one(4), 3);
    }
}
