import React from 'react';
import { Image, View } from 'react-native';
import { useStore } from '../state/store';
import { type Tint } from '../theme';
import { IconTile, SectionIcon } from './icons';
import { Float } from './motion';
import { T } from './text';
import { useSection } from './tint';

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

export function BookTitle({ title, subtitle, icon, tint }: {
  title: string; subtitle?: string; icon?: string; tint?: Tint;
}) {
  const { section } = useSection();
  return (
    <Notebook>
      <Float amplitude={2}>
        {icon ? <IconTile icon={icon} tint={tint} size={52} /> : <SectionIcon section={section ?? 'profil'} size={52} />}
      </Float>
      <View style={{ flex: 1, paddingRight: 8 }}>
        <T v="h2" accessibilityRole="header">{title}</T>
        {!!subtitle && <T v="small">{subtitle}</T>}
      </View>
    </Notebook>
  );
}

export function usePhotosEnabled(): boolean {
  const { settings } = useStore();
  return !settings.simple && !settings.highContrast;
}
