import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { Button, Card, Field, H1, P, Screen } from "@/components/ui";

/** FR-APP-02: EAN-13, EAN-8, UPC-A and GS1 DataMatrix. A GS1 code carries the expiry and batch, so the date fills itself in. */
const TYPES = ["ean13", "ean8", "upc_a", "upc_e", "datamatrix", "qr"] as const;

export default function Scan() {
  const [permission, requestPermission] = useCameraPermissions();
  const [focused, setFocused] = useState(false);
  const [manual, setManual] = useState("");
  const handled = useRef(false);

  // Only one camera preview at a time: run it while this tab is showing.
  useFocusEffect(useCallback(() => {
    setFocused(true); handled.current = false;
    return () => setFocused(false);
  }, []));

  const open = (code: string) => {
    if (handled.current) return;
    handled.current = true;
    router.push({ pathname: "/add", params: { code } });
  };
  const onScan = (r: BarcodeScanningResult) => { if (r.data) open(r.data); };

  return (
    <Screen>
      <H1>Scan a pack</H1>
      <P muted>Point at the barcode. Packs with a square GS1 code fill in the expiry and batch for you.</P>
      {permission?.granted ? (
        focused ? (
          <View style={{ height: 320, borderRadius: 16, overflow: "hidden", backgroundColor: "#000" }}>
            <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: [...TYPES] }} onBarcodeScanned={onScan} />
          </View>
        ) : null
      ) : (
        <Card>
          <P>SmartExpiry uses the camera to read barcodes. Nothing is recorded.</P>
          <Button title={permission?.canAskAgain === false ? "Camera blocked: allow it in Settings" : "Allow camera"} onPress={requestPermission} disabled={permission?.canAskAgain === false} />
        </Card>
      )}
      <Card>
        <Field label="No barcode, or it won't scan?" placeholder="Type the barcode digits" keyboardType="number-pad" value={manual} onChangeText={setManual} onSubmitEditing={() => manual.trim() && open(manual.trim())} />
        <Button kind="secondary" title="Look up this code" onPress={() => { handled.current = false; open(manual.trim()); }} disabled={!manual.trim()} />
        <Button kind="ghost" title="Add without a barcode" onPress={() => router.push("/add")} />
      </Card>
    </Screen>
  );
}
