package com.jfredeluxe.uncooked;

/** Compares version names such as 2.0.0 and v2.1.0-beta. Plain Java, so it can be checked without a phone. */
final class Versions {
    private Versions() {}

    /** True when {@code latest} is a higher version than {@code current}. Anything unreadable counts as not newer. */
    static boolean newer(String latest, String current) {
        int[] a = parts(latest);
        int[] b = parts(current);
        if (a == null || b == null) return false;
        for (int i = 0; i < Math.max(a.length, b.length); i++) {
            int x = i < a.length ? a[i] : 0;
            int y = i < b.length ? b[i] : 0;
            if (x != y) return x > y;
        }
        return false;
    }

    /** "v2.1.0-beta" becomes [2, 1, 0]. Null when it does not start with numbers. */
    static int[] parts(String name) {
        if (name == null) return null;
        String text = name.trim();
        if (text.startsWith("v") || text.startsWith("V")) text = text.substring(1);
        int cut = 0;
        while (cut < text.length() && (Character.isDigit(text.charAt(cut)) || text.charAt(cut) == '.')) cut++;
        text = text.substring(0, cut);
        if (text.isEmpty()) return null;
        String[] pieces = text.split("\\.");
        int[] out = new int[pieces.length];
        for (int i = 0; i < pieces.length; i++) {
            if (pieces[i].isEmpty() || pieces[i].length() > 6) return null;
            out[i] = Integer.parseInt(pieces[i]);
        }
        return out;
    }
}
