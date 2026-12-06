package live.d;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class DIT {
    @Test
    void quadruplesThenAddsTenAcrossItsJar() {
        assertEquals(18, D.quadruplePlusTen(2));
    }
}
