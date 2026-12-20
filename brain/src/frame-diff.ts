/**
 * Tracks consecutive screen frame hashes to gate idle/unchanged frames.
 * Prevents burning API tokens when the screen is static.
 */
export class FrameDiffDetector {
  private lastHash: string | null = null;
  private unchangedStreak = 0;

  check(hash: string): { changed: boolean; unchangedStreak: number } {
    if (this.lastHash === null || this.lastHash !== hash) {
      this.lastHash = hash;
      this.unchangedStreak = 0;
      return { changed: true, unchangedStreak: 0 };
    }
    this.unchangedStreak += 1;
    return { changed: false, unchangedStreak: this.unchangedStreak };
  }

  reset(): void {
    this.lastHash = null;
    this.unchangedStreak = 0;
  }
}
