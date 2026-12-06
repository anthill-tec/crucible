pub fn halve(n: u32) -> u32 {
    n / 2
}

#[cfg(test)]
mod tests {
    #[test]
    fn nxroot_halves() {
        assert_eq!(super::halve(4), 2);
    }
}
