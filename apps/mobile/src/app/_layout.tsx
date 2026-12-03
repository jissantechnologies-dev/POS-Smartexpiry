import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider } from "@/lib/auth";
import { PushBridge } from "@/components/PushBridge";
import { C } from "@/components/ui";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 } } });

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <StatusBar style="dark" />
          <PushBridge />
          <Stack screenOptions={{ headerTintColor: C.brandDark, contentStyle: { backgroundColor: C.bg } }}>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="sign-in" options={{ headerShown: false }} />
            <Stack.Screen name="add" options={{ title: "Add an item", presentation: "modal" }} />
            <Stack.Screen name="item/[id]" options={{ title: "Item" }} />
            <Stack.Screen name="shops" options={{ title: "Linked shops" }} />
            <Stack.Screen name="purchases" options={{ title: "Purchase history" }} />
            <Stack.Screen name="summary" options={{ title: "Monthly summary" }} />
            <Stack.Screen name="privacy" options={{ title: "Your data" }} />
            <Stack.Screen name="inbox" options={{ title: "Messages" }} />
            <Stack.Screen name="reminders" options={{ title: "Reminders" }} />
          </Stack>
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
