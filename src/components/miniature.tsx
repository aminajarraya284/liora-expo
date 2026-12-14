import { useFocusEffect } from 'expo-router';
import React, { useCallback } from 'react';
import { Animated, type ImageSourcePropType, View } from 'react-native';
import type { SectionKey } from '../sections';
import { useStore } from '../state/store';
import { NATIVE_DRIVER, useAnimatedValue } from './motion';
import { frameStep, VIEW_COUNT } from './turntable';

const objects = {
  accueil: require('../../assets/objets/accueil.png'),
  agenda: require('../../assets/objets/agenda.png'),
  traitements: require('../../assets/objets/traitements.png'),
  journal: require('../../assets/objets/journal.png'),
  radio: require('../../assets/objets/radio.png'),
  relaxation: require('../../assets/objets/relaxation.png'),
  'coffre-fort': require('../../assets/objets/coffre-fort.png'),
  cle: require('../../assets/objets/cle.png'),
  urgence: require('../../assets/objets/urgence.png'),
  proches: require('../../assets/objets/proches.png'),
  profil: require('../../assets/objets/profil.png'),
  humeur: require('../../assets/objets/humeur.png'),
  nutrition: require('../../assets/objets/nutrition.png'),
  assistant: require('../../assets/objets/assistant.png'),
  demarches: require('../../assets/objets/demarches.png'),
  actualites: require('../../assets/objets/actualites.png'),
  parametres: require('../../assets/objets/parametres.png'),
  accessibilite: require('../../assets/objets/accessibilite.png'),
  serrure: require('../../assets/objets/serrure.png'),
  notifications: require('../../assets/objets/notifications.png'),
  langue: require('../../assets/objets/langue.png'),
  soleil: require('../../assets/objets/soleil.png'),
  inscription: require('../../assets/objets/inscription.png'),
} satisfies Record<SectionKey, ImageSourcePropType> & Record<string, ImageSourcePropType>;

export type ModelName = keyof typeof objects;

// Chaque planche contient 22 vues d’un modèle 3D, lumière fixe, caméra en arc.
// Une seule texture par scène. La fenêtre ne montre qu’une vue entière à la fois.
const LAST = VIEW_COUNT - 1;

export function Miniature({ name, size = 104, still = false }: { name: ModelName; size?: number; still?: boolean }) {
  const { reduceMotion, settings } = useStore();
  const paused = still || reduceMotion || settings.simple || settings.highContrast;
  const turn = useAnimatedValue(0);
  useFocusEffect(useCallback(() => {
    if (paused) return;
    turn.setValue(0);
    const animation = Animated.loop(Animated.timing(turn, {
      toValue: 1, duration: 3800, easing: frameStep, useNativeDriver: NATIVE_DRIVER, isInteraction: false,
    }));
    animation.start();
    return () => animation.stop();
  }, [turn, paused]));

  const translateX = paused ? -size * 8 : turn.interpolate({
    inputRange: [0, 0.5, 1], outputRange: [0, -size * LAST, 0],
  });
  return (
    <View accessible={false} pointerEvents="none" style={{ width: size, height: size, overflow: 'hidden' }}>
      <Animated.Image source={objects[name]} accessible={false} fadeDuration={0} resizeMode="stretch"
        style={{ width: size * VIEW_COUNT, height: size, transform: [{ translateX }] }} />
    </View>
  );
}
