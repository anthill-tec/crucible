package live.x;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class XIT {
    @Test
    void addsTenAcrossItsJar() {
        assertEquals(12, X.plusTen(2));
    }
}
