import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Platform } from 'react-native';
import { PALETTE, SEMANTIC, LAYOUT, FONTS, RADII, SPACING, TYPE_SCALE } from '../../theme/tokensV2';
import { ScanLineGlyph } from './icons';
import { useTranslation } from '../../i18n';
import {
  DEFAULT_ORDER,
  TAB_GLYPHS,
  TAB_LABEL_KEYS,
  type BottomTabItem,
  type BottomTabBarProps,
} from './BottomTabBar';

/**
 * Web-desktop replacement for the bottom tab bar on root-stack screens
 * (see navigationChrome.ts). Same items, same order, same labels and the same
 * press handlers as BottomTabBar — only laid out as a top row, so no entry is
 * lost when the bottom bar is not drawn.
 */
export function DesktopTopTabs({
  items,
  activeKey,
  onChange,
  testID = 'shell-desktop-top-tabs',
}: BottomTabBarProps) {
  const { t } = useTranslation();
  const byKey = new Map(items.map((item) => [item.key, { ...item, label: t(TAB_LABEL_KEYS[item.key]) }]));
  const ordered = DEFAULT_ORDER.map((key) => byKey.get(key)).filter(Boolean) as BottomTabItem[];

  const handlePress = (item: BottomTabItem) => {
    item.onPress?.();
    onChange?.(item);
  };

  return (
    <View style={styles.root} testID={testID}>
      <View style={styles.row} accessibilityRole="tablist">
        {ordered.map((item) => {
          const active = item.key === activeKey;
          const tint = active ? PALETTE.accent : SEMANTIC.onBgMuted;
          const icon =
            item.icon ??
            (item.key === 'scan' ? <ScanLineGlyph color={tint} size={18} /> : TAB_GLYPHS[item.key]?.(tint));
          const ariaProps: Record<string, unknown> = { 'aria-selected': active };
          return (
            <TouchableOpacity
              key={item.key}
              onPress={() => handlePress(item)}
              activeOpacity={0.7}
              style={[styles.tab, active && styles.tabActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={item.label}
              testID={`${testID}-${item.key}`}
              {...ariaProps}
            >
              {icon ?? <Text style={styles.glyph}>{item.glyph ?? '•'}</Text>}
              <Text style={[styles.label, active && styles.labelActive]} numberOfLines={1}>
                {item.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    width: '100%',
    borderBottomWidth: 1,
    borderColor: PALETTE.border,
  },
  row: {
    width: '100%',
    maxWidth: LAYOUT.contentDesktop,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingHorizontal: LAYOUT.safeMobile,
    paddingVertical: SPACING.sm,
  },
  tab: {
    minHeight: LAYOUT.minTouch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: SPACING.lg,
    borderRadius: RADII.pill,
  },
  tabActive: {
    backgroundColor: PALETTE.accent + '22',
  },
  glyph: {
    fontSize: 16,
    color: SEMANTIC.onBgMuted,
  },
  label: {
    fontFamily: Platform.OS === 'web' ? FONTS.body : undefined,
    fontSize: TYPE_SCALE.label.size,
    lineHeight: TYPE_SCALE.label.lineHeight,
    color: SEMANTIC.onBgMuted,
  },
  labelActive: {
    color: PALETTE.accent,
    fontWeight: '600',
  },
});

export default DesktopTopTabs;
