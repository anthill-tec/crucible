pub fn double_plus_one(n: u32) -> u32 {
    nxa::double(n) + 1
}

#[cfg(test)]
mod tests {
    #[test]
    fn nxb_doubles_plus_one() {
        assert_eq!(super::double_plus_one(2), 5);
    }
}
