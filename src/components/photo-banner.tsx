import { LinearGradient } from 'expo-linear-gradient';
import React from 'react';
import { Image, StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Ellipse, Path } from 'react-native-svg';
import { useStore } from '../state/store';
import { C, shadow, type Tint } from '../theme';
import { Miniature, type ModelName } from './miniature';
import { T } from './text';
import { usePalette, useSection } from './tint';

/** Le texte reste natif. La reliure occupe 30 % du carnet et le bas des pages 14 %. */
export function Notebook({ children }: { children: React.ReactNode }) {
  const [height, setHeight] = React.useState(72);
  return (
    <View style={{ marginHorizontal: -6, marginBottom: 10, paddingTop: height * 0.66, paddingBottom: height * 0.34 }}>
      <Image source={require('../../assets/carnet.png')} accessible={false} resizeMode="stretch"
        style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }} />
      <View onLayout={event => setHeight(Math.ceil(event.nativeEvent.layout.height))}
        style={{ minHeight: 72, paddingHorizontal: '7%', paddingVertical: 5, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {children}
      </View>
    </View>
  );
}

function Stage({ name, size, tint }: { name: ModelName; size: number; tint?: Tint }) {
  const palette = usePalette(tint);
  return (
    <View pointerEvents="none" style={{ width: size, height: size + 14 }}>
      <Svg width={size} height={size + 14} viewBox="0 0 120 134" style={StyleSheet.absoluteFill}>
        <Ellipse cx="60" cy="115" rx="54" ry="12" fill={palette.ink} opacity={0.16} />
        <Ellipse cx="60" cy="111" rx="52" ry="12" fill="#BC914E" />
        <Ellipse cx="60" cy="108" rx="52" ry="12" fill="#E8C789" />
        <Ellipse cx="60" cy="105" rx="52" ry="12" fill="#FFFAEF" />
        <Ellipse cx="60" cy="105" rx="36" ry="7" fill={palette.ink} opacity={0.10} />
        <Ellipse cx="60" cy="105" rx="25" ry="4" fill={palette.ink} opacity={0.16} />
        <Path fill="#C18D36" d="M12 17Q13 26 20 27Q13 28 12 37Q11 28 4 27Q11 26 12 17" />
        <Path fill="#FFFFFF" d="M110 56Q111 63 116 64Q111 65 110 72Q109 65 104 64Q109 63 110 56" />
      </Svg>
      <View style={{ alignSelf: 'center' }}>
        <Miniature name={name} size={Math.round(size * 0.91)} />
      </View>
    </View>
  );
}

/** Chaque rubrique possède sa propre miniature. Les titres restent accessibles aux lecteurs d’écran. */
export function BookTitle({ title, subtitle, model, tint, action }: {
  title: string; subtitle?: string; model?: ModelName; tint?: Tint; action?: React.ReactNode;
}) {
  const { section } = useSection();
  const { settings } = useStore();
  const palette = usePalette(tint);
  const { width } = useWindowDimensions();
  const compact = width < 365 || settings.bigText;
  const size = compact ? 82 : width < 415 ? 108 : 124;
  return (
    <View style={[st.cover, shadow(0.12)]}>
      <LinearGradient colors={[C.ivory, '#FFF9EF', palette.soft]} start={{ x: 0, y: 0.1 }} end={{ x: 1, y: 0.6 }}
        locations={[0, 0.43, 1]} style={[st.scene, compact && { paddingHorizontal: 12 }]}>
        <View pointerEvents="none" style={[st.arc, { backgroundColor: palette.btn[0], right: size * 0.1 - 158 }]} />
        <View style={{ flex: 1, paddingVertical: 8 }}>
          <View style={{ backgroundColor: C.gold, width: 32, height: 3, borderRadius: 2, marginBottom: 8 }} />
          <T v="h2" accessibilityRole="header">{title}</T>
          {!!subtitle && <T v="small" style={{ marginTop: 5 }}>{subtitle}</T>}
          {action}
        </View>
        <Stage name={model ?? section ?? 'accueil'} size={size} tint={tint} />
      </LinearGradient>
    </View>
  );
}

const st = StyleSheet.create({
  cover: { backgroundColor: C.goldSoft, paddingBottom: 4, borderRadius: 24, marginTop: 4, marginBottom: 14 },
  scene: {
    overflow: 'hidden', borderColor: C.ivory, borderWidth: 1, borderRadius: 24,
    flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 18, paddingRight: 12, paddingVertical: 10,
  },
  arc: { position: 'absolute', height: 290, width: 290, borderRadius: 145, top: -68, opacity: 0.11 },
});

export function usePhotosEnabled(): boolean {
  const { settings } = useStore();
  return !settings.simple && !settings.highContrast;
}
