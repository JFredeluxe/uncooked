package com.jfredeluxe.uncooked;

/** Checks the update comparison without a phone. Run by scripts/android-checks.sh. */
public final class VersionsCheck {
    private static int failed;

    private static void is(boolean expected, String latest, String current) {
        boolean got = Versions.newer(latest, current);
        if (got != expected) {
            failed++;
            System.out.println("FAIL: newer(" + latest + ", " + current + ") was " + got + ", wanted " + expected);
        }
    }

    public static void main(String[] args) {
        is(true, "2.0.1", "2.0.0");
        is(true, "v2.1.0", "2.0.0");
        is(true, "10.0.0", "9.9.9");        // numbers, not text
        is(true, "2.0.0.1", "2.0.0");       // longer wins when the rest is equal
        is(false, "2.0.0", "2.0.0");
        is(false, "v2.0.0", "2.0.0");
        is(false, "1.9.9", "2.0.0");
        is(false, "2.0", "2.0.0");          // missing parts count as zero
        is(true, "2.1-beta", "2.0.0");      // a suffix is ignored, not an error
        is(false, "", "2.0.0");             // unreadable is never an update
        is(false, "latest", "2.0.0");
        is(false, null, "2.0.0");
        is(false, "2.0.0", null);
        is(false, "99999999.0", "2.0.0");   // absurd numbers are refused, not crashed on
        if (failed > 0) {
            System.out.println(failed + " failed");
            System.exit(1);
        }
        System.out.println("Versions: all checks passed");
    }
}
