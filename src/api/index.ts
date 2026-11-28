import type { AppSupabaseClient } from '@/api/client'
import { createActivityApi } from './activity'
import { createFoodApi } from './food'
import { createHydrationApi } from './hydration'
import { createIdeasApi } from './ideas'
import { createInboxApi } from './inbox'
import { createLlmUsageApi } from './llmUsage'
import { createMealLogApi } from './mealLog'
import { createMealsApi } from './meals'
import { createMonMarcheApi } from './monmarche'
import { createPhotosApi } from './photos'
import { createPushApi } from './push'
import { createRecipesApi } from './recipes'
import { createSettingsApi } from './settings'
import { createShoppingApi } from './shopping'
import { createWeightsApi } from './weights'
import { createAgendaApi } from '@/modules/agenda/api'
import { createPlantsApi } from '@/modules/plantes/api'
import { createKnittingApi } from '@/modules/tricot/api'
import { createWeekPlanApi } from '@/modules/repas/api'

export function createApi(db: AppSupabaseClient) {
  return {
    meals: createMealsApi(db),
    recipes: createRecipesApi(db),
    photos: createPhotosApi(db),
    weights: createWeightsApi(db),
    food: createFoodApi(db),
    mealLog: createMealLogApi(db),
    inbox: createInboxApi(db),
    shopping: createShoppingApi(db),
    monmarche: createMonMarcheApi(db),
    push: createPushApi(db),
    ideas: createIdeasApi(db),
    settings: createSettingsApi(db),
    hydration: createHydrationApi(db),
    knitting: createKnittingApi(db),
    plants: createPlantsApi(db),
    agenda: createAgendaApi(db),
    activity: createActivityApi(db),
    weekPlan: createWeekPlanApi(db),
    llmUsage: createLlmUsageApi(db),
  }
}

export type Api = ReturnType<typeof createApi>
export { AppError, DuplicateRecipeUrlError, RecipeInUseError, errorMessage, toAppError } from './errors'
