/**
 * The withdrawal path ("The customer wants these photos deleted" and its "Delete these photos?" confirm) stays OFF until a purge job
 * exists. The confirm says "We will start deleting the photo files", which would be a promise nothing keeps (QC Mini, MN-04).
 * With this constant false, nothing renders it and the bundler removes the dead branch and its string. A test checks both.
 */
export const WITHDRAWAL_UI_ENABLED = false as boolean;
