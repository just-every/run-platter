/** Signed copies in one download. More of them come in further parts, so one download stays small enough to build. */
export const agreementsPerPart = 25
/** Uploaded copies of offers signed on paper that fit in one part. A copy may be 10 MB, and all of a part is built in memory. */
export const paperBytesPerPart = 30 * 1024 * 1024
