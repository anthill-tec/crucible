package live.c;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class CIT {
    @Test
    void triplesAcrossItsJar() {
        assertEquals(9, C.thrice(3));
    }
}
