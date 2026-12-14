import React from 'react';
import { KeyboardAvoidingView, Platform, View } from 'react-native';
import { type Tint, TINTS } from './theme';
import { Card, CircleBtn, Icon, Logo, BookTitle, Screen, T, useBack, usePhotosEnabled } from './ui';

/** Gabarit commun aux écrans Connexion, Créer un compte et Mot de passe oublié. */
export function AuthShell({
  title, tint, back, speak, badgeIcon, cardTitle, cardText, children, below, action,
}: {
  title: string;
  /** Couleur de l'écran : rose pour la connexion, or pour l'inscription, violet pour le mot de passe oublié. */
  tint: Tint;
  back?: boolean;
  speak: string;
  badgeIcon: string;
  cardTitle: string;
  cardText: string;
  children: React.ReactNode;
  below?: React.ReactNode;
  action?: React.ReactNode;
}) {
  const goBack = useBack('/login');
  const photosEnabled = usePhotosEnabled();
  const palette = TINTS[tint];
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen tint={tint} speak={speak}>
        <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, marginBottom: 6 }}>
          <View style={{ width: 44 }}>{back && <CircleBtn icon="chevron-back" onPress={goBack} label="Retour" />}</View>
          <View style={{ flex: 1, alignItems: 'center' }}><Logo size={30} /></View>
          <View style={{ width: 44 }} />
        </View>
        {photosEnabled ? (
          <BookTitle title={title} action={action} model={badgeIcon === 'lock-closed-outline' ? 'cle' : badgeIcon === 'person-add-outline' ? 'inscription' : 'accueil'} />
        ) : (
          <View style={{ marginVertical: 16 }}>
            <T v="h1" accessibilityRole="header">{title}</T>
            {action}
          </View>
        )}
        <Card pad={18}>
          <View style={{ flexDirection: 'row', gap: 14, marginBottom: 18 }}>
            <View style={{ width: 68, height: 68, borderRadius: 34, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.soft }}>
              <Icon name={badgeIcon} size={36} color={palette.ink} />
            </View>
            <View style={{ flex: 1 }}>
              <T v="h2">{cardTitle}</T>
              <T style={{ marginTop: 4 }}>{cardText}</T>
            </View>
          </View>
          {children}
        </Card>
        {below}
      </Screen>
    </KeyboardAvoidingView>
  );
}
