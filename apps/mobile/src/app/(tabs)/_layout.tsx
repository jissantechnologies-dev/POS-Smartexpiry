import { Redirect, Tabs } from "expo-router";
import { Text, type ColorValue } from "react-native";
import { useAuth } from "@/lib/auth";
import { C, Loading } from "@/components/ui";

const icon = (glyph: string) => ({ color }: { color: ColorValue }) => <Text style={{ color, fontSize: 18 }}>{glyph}</Text>;

export default function TabsLayout() {
  const { status } = useAuth();
  if (status === "loading") return <Loading />;
  if (status === "signedOut") return <Redirect href="/sign-in" />;
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: C.brand, headerShown: false }}>
      <Tabs.Screen name="index" options={{ title: "Kitchen", tabBarIcon: icon("▦") }} />
      <Tabs.Screen name="scan" options={{ title: "Scan", tabBarIcon: icon("⌁") }} />
      <Tabs.Screen name="family" options={{ title: "Family", tabBarIcon: icon("☺") }} />
      <Tabs.Screen name="account" options={{ title: "Account", tabBarIcon: icon("☰") }} />
    </Tabs>
  );
}
