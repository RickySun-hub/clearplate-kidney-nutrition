import { useEffect, useMemo, useState } from 'react';

export function useRecipeLibrary(enabled, customRecipes, customRecipeDetails) {
  const [catalog, setCatalog] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || catalog) return;
    let current = true;
    setFailed(false);
    import('../data/recipeLibrary.js').then(value => {
      if (current) setCatalog(value);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [enabled, catalog, attempt]);
  useEffect(() => {
    if (!enabled || !failed) return;
    const retry = () => setAttempt(n => n + 1);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [enabled, failed]);
  const recipes = useMemo(() => [...(catalog?.recipes || []), ...customRecipes], [catalog, customRecipes]);
  const recipeDetails = useMemo(() => ({ ...catalog?.details, ...customRecipeDetails }), [catalog, customRecipeDetails]);
  const recipesById = useMemo(() => Object.fromEntries(recipes.map(item => [item.id, item])), [recipes]);
  return { recipes, recipeDetails, recipesById, images: catalog?.images, loaded: !!catalog, failed, retry: () => setAttempt(n => n + 1) };
}
