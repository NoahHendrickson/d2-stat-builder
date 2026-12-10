import type { TheoryRecipe } from "./types";

/**
 * A recipe Builds can make from the player's own gear: an exact build (not a close one)
 * with all five pieces owned, the exotic included. Its card offers "Use in Builds".
 */
export function ownsEveryPiece(recipe: Pick<TheoryRecipe, "owned" | "pieces" | "short">): boolean {
  return !recipe.short && recipe.pieces.length > 0 && recipe.owned === recipe.pieces.length;
}
