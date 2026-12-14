/** Nombre de vues de chaque objet, alignées horizontalement dans sa planche PNG. */
export const VIEW_COUNT = 22;
const STEPS = (VIEW_COUNT - 1) * 2;

/** Avance d'une vue entière à la fois, sur un aller-retour complet. */
export const frameStep = (time: number) => Math.round(time * STEPS) / STEPS;
