/** How a segment should be performed: at most one emotion and one style. */
export interface Direction {
    emotion?: string | null;
    style?: string | null;
}
