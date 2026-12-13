package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCompleteUTF8Prefix(t *testing.T) {
	data := []byte("btop: \xe2\x94") // split UTF-8 box-drawing rune at end of the SSH read
	cut := completeUTF8Prefix(data)
	if string(data[:cut]) != "btop: " || string(data[cut:]) != "\xe2\x94" {
		t.Fatalf("split rune was not retained: cut=%d prefix=%q tail=%q", cut, data[:cut], data[cut:])
	}
	joined := append(append([]byte(nil), data[cut:]...), 0x80)
	if cut = completeUTF8Prefix(joined); cut != len(joined) {
		t.Fatalf("complete rune should be emitted, got cut %d of %d", cut, len(joined))
	}
}

func TestVaultEncryptUnlockAndSaveHost(t *testing.T) {
	path := filepath.Join(t.TempDir(), "vault.sfv")
	a := NewApp()
	if err := a.InitializeVault(path, "correct horse battery"); err != nil {
		t.Fatal(err)
	}
	h, err := a.SaveHost(Host{Name: "test", Address: "example.test", Port: 22, Username: "operator", AuthType: "password", Password: "never-in-plaintext"})
	if err != nil {
		t.Fatal(err)
	}
	if h.ID == "" {
		t.Fatal("expected generated host ID")
	}
	contents, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(contents), "never-in-plaintext") || strings.Contains(string(contents), "example.test") {
		t.Fatal("vault contains plaintext secrets")
	}
	if err = a.LockVault(); err != nil {
		t.Fatal(err)
	}
	if err = a.UnlockVault(path, "wrong password"); err == nil {
		t.Fatal("expected wrong password to fail")
	}
	if err = a.UnlockVault(path, "correct horse battery"); err != nil {
		t.Fatal(err)
	}
	got, err := a.GetHost(h.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Password != "never-in-plaintext" {
		t.Fatalf("secret did not round-trip: %q", got.Password)
	}
	listed, err := a.ListHosts()
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || listed[0].Password != "" {
		t.Fatal("ListHosts should redact credentials")
	}
}
