package main

import (
	"golang.org/x/crypto/ssh"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestKeyPairVaultCRUD(t *testing.T) {
	vaultPath := filepath.Join(t.TempDir(), "keys.sfv")
	app := NewApp()
	if err := app.InitializeVault(vaultPath, "strong test password"); err != nil {
		t.Fatal(err)
	}
	generated, err := app.GenerateSSHKeyPair("ed25519", "key passphrase", "manager test")
	if err != nil {
		t.Fatal(err)
	}
	info, err := app.SaveKeyPair(SSHKeyPair{Name: "deploy", Algorithm: "ed25519", Comment: "manager test", PrivateKey: generated["privateKey"], PublicKey: generated["publicKey"], Passphrase: "key passphrase"})
	if err != nil {
		t.Fatal(err)
	}
	if info.ID == "" || info.Fingerprint == "" {
		t.Fatalf("expected key ID and fingerprint: %#v", info)
	}
	listed, err := app.ListKeyPairs()
	if err != nil || len(listed) != 1 || listed[0].Name != "deploy" {
		t.Fatalf("unexpected key list: %#v, %v", listed, err)
	}
	if _, err := app.GetKeyPair(info.ID); err != nil {
		t.Fatal(err)
	}
	if err := app.LockVault(); err != nil {
		t.Fatal(err)
	}
	if err := app.UnlockVault(vaultPath, "strong test password"); err != nil {
		t.Fatal(err)
	}
	stored, err := app.GetKeyPair(info.ID)
	if err != nil || stored.Passphrase != "key passphrase" {
		t.Fatalf("encrypted key material did not round-trip: %v", err)
	}
	if err := app.DeleteKeyPair(info.ID); err != nil {
		t.Fatal(err)
	}
	listed, err = app.ListKeyPairs()
	if err != nil || len(listed) != 0 {
		t.Fatalf("key delete failed: %#v, %v", listed, err)
	}
}

func TestGenerateSSHKeyPair(t *testing.T) {
	app := NewApp()
	pair, err := app.GenerateSSHKeyPair("ed25519", "safe passphrase", "deploy key")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(pair["publicKey"], "ssh-ed25519 ") || !strings.HasSuffix(strings.TrimSpace(pair["publicKey"]), "deploy key") {
		t.Fatalf("unexpected public key: %q", pair["publicKey"])
	}
	if _, err := ssh.ParsePrivateKey([]byte(pair["privateKey"])); err == nil {
		t.Fatal("passphrase-protected private key parsed without a passphrase")
	}
	if _, err := ssh.ParsePrivateKeyWithPassphrase([]byte(pair["privateKey"]), []byte("safe passphrase")); err != nil {
		t.Fatalf("could not parse generated encrypted key: %v", err)
	}
	rsaPair, err := app.GenerateSSHKeyPair("rsa", "rsa passphrase", "rsa test")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(rsaPair["publicKey"], "ssh-rsa ") {
		t.Fatalf("unexpected RSA public key: %q", rsaPair["publicKey"])
	}
	if _, err := ssh.ParsePrivateKeyWithPassphrase([]byte(rsaPair["privateKey"]), []byte("rsa passphrase")); err != nil {
		t.Fatalf("could not parse generated encrypted RSA key: %v", err)
	}
	if _, err := app.GenerateSSHKeyPair("unsupported", "", ""); err == nil {
		t.Fatal("expected unsupported algorithm to fail")
	}
}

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
