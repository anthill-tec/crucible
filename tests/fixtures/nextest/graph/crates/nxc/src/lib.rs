pub fn triple(n: u32) -> u32 {
    n * 3
}

#[cfg(test)]
mod tests {
    #[test]
    fn nxc_triples() {
        assert_eq!(super::triple(2), 6);
    }
}
