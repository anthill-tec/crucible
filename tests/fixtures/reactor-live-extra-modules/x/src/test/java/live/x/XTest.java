package live.x;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class XTest {
    @Test
    void addsTen() {
        assertEquals(12, X.plusTen(2));
    }
}
