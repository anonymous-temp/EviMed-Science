"""Extremal tables when a reporting cutoff falls within a date bucket.

Inputs in (a,b,c,d) order are disjoint deduplicated reports, event then
other for the index and comparator. Every report in the unresolved bucket
can fall on either side independently. Additional restrictions such as known
monthly margins require a different feasible set.
"""


def window_tables(before, unresolved):
    """Construct witnesses for a positive-cell reporting odds ratio.

    With no corrections the ratio is ad/(bc). Its lowest feasible value puts
    all extra b,c reports before the cutoff, and its highest puts all extra a,d
    reports before it. These also bound the lower endpoint for the log-Wald
    interval with z=1.96. For s=sqrt(sum(1/x)) the derivative of the log lower
    endpoint in b or c is (-1 + .98/(x*s))/x, negative since x*s >= sqrt(x)
    and x >= 1. For a and d the derivative is positive. Any additional minimum
    a requirement is monotone in the same direction. Use the existing replay
    engine on the two tables to examine the specified decision separately.
    """
    for group in (before, unresolved):
        if not isinstance(group, (tuple, list)) or len(group) != 4 or any(
                type(x) is not int or x < 0 for x in group):
            raise ValueError("expected-four-nonnegative-counts")
    if not all(before):
        return dict(status="zero-cell-review", minimum=None, maximum=None)
    a,b,c,d = before
    p,q,r,s = unresolved
    return dict(status="bounded" if any(unresolved) else "identified",
                minimum=(a, b+q, c+r, d), maximum=(a+p, b, c, d+s))
