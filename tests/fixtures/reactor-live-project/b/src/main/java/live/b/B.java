package live.b;

import live.a.A;

public final class B {
    private B() {
    }

    public static int quadruple(int x) {
        return A.twice(A.twice(x));
    }
}
