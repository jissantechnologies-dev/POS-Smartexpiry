import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, type TextInputProps, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { errorText } from "@/lib/api";

export const C = {
  brand: "#15803d", brandDark: "#166534", brandSoft: "#dcfce7",
  ink: "#0f172a", ink2: "#475569", ink3: "#94a3b8", line: "#e2e8f0", bg: "#f8fafc", card: "#ffffff",
  red: "#b91c1c", redSoft: "#fee2e2", amber: "#b45309", amberSoft: "#fef3c7", blue: "#1d4ed8", blueSoft: "#dbeafe",
};

export function Screen({ children, scroll = true, edges }: { children: ReactNode; scroll?: boolean; edges?: ("top" | "bottom")[] }) {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }} edges={edges ?? ["top"]}>
      {scroll ? <ScrollView contentContainerStyle={s.screen} keyboardShouldPersistTaps="handled">{children}</ScrollView> : <View style={[s.screen, { flex: 1 }]}>{children}</View>}
    </SafeAreaView>
  );
}

export function H1({ children }: { children: ReactNode }) { return <Text style={s.h1}>{children}</Text>; }
export function H2({ children }: { children: ReactNode }) { return <Text style={s.h2}>{children}</Text>; }
export function P({ children, muted, small, style }: { children: ReactNode; muted?: boolean; small?: boolean; style?: object }) {
  return <Text style={[s.p, muted && { color: C.ink2 }, small && { fontSize: 13 }, style]}>{children}</Text>;
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function Button({ title, onPress, kind = "primary", disabled, busy, small }: {
  title: string; onPress: () => void; kind?: "primary" | "secondary" | "danger" | "ghost"; disabled?: boolean; busy?: boolean; small?: boolean;
}) {
  const bg = kind === "primary" ? C.brand : kind === "danger" ? C.red : kind === "secondary" ? C.card : "transparent";
  const fg = kind === "primary" || kind === "danger" ? "#fff" : kind === "ghost" ? C.brandDark : C.ink;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled || busy}
      style={({ pressed }) => [s.btn, small && s.btnSmall, { backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 }, kind === "secondary" && { borderWidth: 1, borderColor: C.line }]}>
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[s.btnText, small && { fontSize: 14 }, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, hint, ...rest }: TextInputProps & { label: string; hint?: string }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput placeholderTextColor={C.ink3} {...rest} style={[s.input, rest.multiline && { minHeight: 80, textAlignVertical: "top" }, rest.style]} />
      {hint ? <Text style={s.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Chip({ label, active, onPress, tone }: { label: string; active?: boolean; onPress?: () => void; tone?: "red" | "amber" | "blue" | "green" }) {
  const t = tone === "red" ? [C.redSoft, C.red] : tone === "amber" ? [C.amberSoft, C.amber] : tone === "blue" ? [C.blueSoft, C.blue] : [C.brandSoft, C.brandDark];
  const style = active ? { backgroundColor: C.brand, borderColor: C.brand } : tone ? { backgroundColor: t[0], borderColor: t[0] } : { backgroundColor: C.card, borderColor: C.line };
  const color = active ? "#fff" : tone ? t[1] : C.ink;
  const body = <Text style={[s.chipText, { color }]}>{label}</Text>;
  return onPress
    ? <Pressable accessibilityRole="button" accessibilityState={{ selected: !!active }} onPress={onPress} style={[s.chip, style]}>{body}</Pressable>
    : <View style={[s.chip, style]}>{body}</View>;
}

export function Row({ children, gap = 8, wrap, style }: { children: ReactNode; gap?: number; wrap?: boolean; style?: ViewStyle }) {
  return <View style={[{ flexDirection: "row", alignItems: "center", gap }, wrap && { flexWrap: "wrap" }, style]}>{children}</View>;
}

export function Toggle({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <Row style={{ justifyContent: "space-between" }}>
      <View style={{ flex: 1 }}><Text style={s.p}>{label}</Text>{hint ? <Text style={s.hint}>{hint}</Text> : null}</View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: C.brand }} />
    </Row>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <View style={s.error}><Text style={{ color: C.red }}>{errorText(error)}</Text></View>;
}

export function Notice({ children, tone = "blue" }: { children: ReactNode; tone?: "blue" | "amber" | "green" }) {
  const [bg, fg] = tone === "amber" ? [C.amberSoft, C.amber] : tone === "green" ? [C.brandSoft, C.brandDark] : [C.blueSoft, C.blue];
  return <View style={[s.notice, { backgroundColor: bg }]}><Text style={{ color: fg }}>{children}</Text></View>;
}

export function Loading() {
  return <View style={{ padding: 32, alignItems: "center" }}><ActivityIndicator color={C.brand} /></View>;
}

export function Divider() { return <View style={{ height: 1, backgroundColor: C.line, marginVertical: 4 }} />; }

const s = StyleSheet.create({
  screen: { padding: 16, gap: 12, paddingBottom: 40 },
  h1: { fontSize: 24, fontWeight: "700", color: C.ink },
  h2: { fontSize: 17, fontWeight: "700", color: C.ink },
  p: { fontSize: 15, color: C.ink, lineHeight: 21 },
  card: { backgroundColor: C.card, borderRadius: 14, padding: 14, gap: 10, borderWidth: 1, borderColor: C.line },
  btn: { borderRadius: 12, paddingVertical: 13, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  btnSmall: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 10 },
  btnText: { fontSize: 16, fontWeight: "600" },
  label: { fontSize: 13, fontWeight: "600", color: C.ink2 },
  hint: { fontSize: 12, color: C.ink2 },
  input: { borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, backgroundColor: "#fff", color: C.ink },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { fontSize: 13, fontWeight: "600" },
  error: { backgroundColor: C.redSoft, borderRadius: 10, padding: 10 },
  notice: { borderRadius: 10, padding: 10 },
});
