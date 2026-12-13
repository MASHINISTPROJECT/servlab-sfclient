package main

import (
	"archive/zip"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/crypto/scrypt"
	"golang.org/x/crypto/ssh"
)

type Host struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Address       string `json:"address"`
	Port          int    `json:"port"`
	Username      string `json:"username"`
	AuthType      string `json:"authType"` // password | key
	Password      string `json:"password,omitempty"`
	PrivateKey    string `json:"privateKey,omitempty"`
	KeyPassphrase string `json:"keyPassphrase,omitempty"`
	Group         string `json:"group,omitempty"`
	Color         string `json:"color,omitempty"`
	Fingerprint   string `json:"fingerprint,omitempty"`
	CreatedAt     string `json:"createdAt"`
}

type SSHKeyPair struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Algorithm  string `json:"algorithm"`
	Comment    string `json:"comment,omitempty"`
	PrivateKey string `json:"privateKey"`
	PublicKey  string `json:"publicKey"`
	Passphrase string `json:"passphrase,omitempty"`
	CreatedAt  string `json:"createdAt"`
}

type SSHKeyPairInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Algorithm   string `json:"algorithm"`
	Comment     string `json:"comment,omitempty"`
	Fingerprint string `json:"fingerprint"`
	CreatedAt   string `json:"createdAt"`
}

type vaultData struct {
	Hosts    []Host       `json:"hosts"`
	KeyPairs []SSHKeyPair `json:"keyPairs,omitempty"`
}
type vaultEnvelope struct {
	Version int    `json:"version"`
	Salt    string `json:"salt"`
	Nonce   string `json:"nonce"`
	Data    string `json:"data"`
}
type shellSession struct {
	client  *ssh.Client
	session *ssh.Session
	stdin   io.WriteCloser
}

type sftpUploadTransfer struct {
	mu      sync.Mutex
	client  *ssh.Client
	sftp    *sftp.Client
	file    *sftp.File
	remote  string
	total   int64
	written int64
}

type App struct {
	ctx       context.Context
	mu        sync.RWMutex
	vault     vaultData
	vaultPath string
	key       []byte
	unlocked  bool
	sessions  map[string]*shellSession
	uploadMu  sync.Mutex
	uploads   map[string]*sftpUploadTransfer
}

func (a *App) SetAppTheme(theme string) {
	if a.ctx == nil {
		return
	}
	switch theme {
	case "light":
		runtime.WindowSetLightTheme(a.ctx)
		runtime.WindowSetBackgroundColour(a.ctx, 242, 244, 248, 255)
	case "blue":
		runtime.WindowSetDarkTheme(a.ctx)
		runtime.WindowSetBackgroundColour(a.ctx, 7, 17, 31, 255)
	default:
		runtime.WindowSetDarkTheme(a.ctx)
		runtime.WindowSetBackgroundColour(a.ctx, 10, 10, 10, 255)
	}
}

func NewApp() *App {
	return &App{sessions: make(map[string]*shellSession), uploads: make(map[string]*sftpUploadTransfer), vault: vaultData{Hosts: []Host{}}}
}
func (a *App) startup(ctx context.Context) { a.ctx = ctx }
func (a *App) shutdown(ctx context.Context) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for id, session := range a.sessions {
		_ = session.session.Close()
		_ = session.client.Close()
		delete(a.sessions, id)
	}
	a.uploadMu.Lock()
	for id, upload := range a.uploads {
		_ = upload.file.Close()
		_ = upload.sftp.Close()
		_ = upload.client.Close()
		delete(a.uploads, id)
	}
	a.uploadMu.Unlock()
	zero(a.key)
}
func (a *App) DefaultVaultPath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "ServLab", "SFClient", "vault.sfv")
}
func (a *App) VaultExists(path string) bool {
	if strings.TrimSpace(path) == "" {
		path = a.DefaultVaultPath()
	}
	_, err := os.Stat(path)
	return err == nil
}
func (a *App) InitializeVault(path, password string) error {
	if strings.TrimSpace(path) == "" {
		path = a.DefaultVaultPath()
	}
	if len(password) < 8 {
		return errors.New("задайте мастер-пароль минимум из 8 символов")
	}
	if _, err := os.Stat(path); err == nil {
		return errors.New("файл хранилища уже существует")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.vault = vaultData{Hosts: []Host{}}
	a.vaultPath = path
	return a.saveWithPassword(password)
}
func (a *App) UnlockVault(path, password string) error {
	if strings.TrimSpace(path) == "" {
		path = a.DefaultVaultPath()
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("не удалось прочитать хранилище: %w", err)
	}
	var env vaultEnvelope
	if err = json.Unmarshal(b, &env); err != nil {
		return errors.New("неверный формат файла хранилища")
	}
	if env.Version != 1 {
		return errors.New("версия хранилища не поддерживается")
	}
	salt, err := base64.StdEncoding.DecodeString(env.Salt)
	if err != nil {
		return errors.New("повреждён файл хранилища")
	}
	nonce, err := base64.StdEncoding.DecodeString(env.Nonce)
	if err != nil {
		return errors.New("повреждён файл хранилища")
	}
	ciphertext, err := base64.StdEncoding.DecodeString(env.Data)
	if err != nil {
		return errors.New("повреждён файл хранилища")
	}
	key, err := scrypt.Key([]byte(password), salt, 1<<15, 8, 1, 32)
	if err != nil {
		return err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		zero(key)
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		zero(key)
		return err
	}
	plain, err := gcm.Open(nil, nonce, ciphertext, []byte("ServLab SFClient vault v1"))
	if err != nil {
		zero(key)
		return errors.New("неверный мастер-пароль или повреждён файл")
	}
	var data vaultData
	if err = json.Unmarshal(plain, &data); err != nil {
		zero(key)
		return errors.New("содержимое хранилища повреждено")
	}
	if data.Hosts == nil {
		data.Hosts = []Host{}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	zero(a.key)
	a.vault = data
	a.key = key
	a.vaultPath = path
	a.unlocked = true
	return nil
}
func (a *App) saveWithPassword(password string) error {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return err
	}
	key, err := scrypt.Key([]byte(password), salt, 1<<15, 8, 1, 32)
	if err != nil {
		return err
	}
	plain, err := json.Marshal(a.vault)
	if err != nil {
		zero(key)
		return err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		zero(key)
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		zero(key)
		return err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		zero(key)
		return err
	}
	data := gcm.Seal(nil, nonce, plain, []byte("ServLab SFClient vault v1"))
	env := vaultEnvelope{Version: 1, Salt: base64.StdEncoding.EncodeToString(salt), Nonce: base64.StdEncoding.EncodeToString(nonce), Data: base64.StdEncoding.EncodeToString(data)}
	encoded, err := json.MarshalIndent(env, "", "  ")
	if err != nil {
		zero(key)
		return err
	}
	if err = os.MkdirAll(filepath.Dir(a.vaultPath), 0700); err != nil {
		zero(key)
		return err
	}
	tmp := a.vaultPath + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
	if err != nil {
		zero(key)
		return err
	}
	if _, err = f.Write(encoded); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		zero(key)
		return err
	}
	if err = f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		zero(key)
		return err
	}
	if err = f.Close(); err != nil {
		_ = os.Remove(tmp)
		zero(key)
		return err
	}
	if err = os.Rename(tmp, a.vaultPath); err != nil {
		_ = os.Remove(tmp)
		zero(key)
		return err
	}
	zero(a.key)
	a.key = key
	a.unlocked = true
	return nil
}
func (a *App) ensureUnlocked() error {
	if !a.unlocked || len(a.key) == 0 {
		return errors.New("сначала откройте хранилище")
	}
	return nil
}
func (a *App) save() error {
	if err := a.ensureUnlocked(); err != nil {
		return err
	}
	return a.saveWithPasswordFromKey()
}

// Re-encrypt with the active key's equivalent password-free derived material: use a fresh nonce/salt and the current key directly.
func (a *App) saveWithPasswordFromKey() error {
	plain, err := json.Marshal(a.vault)
	if err != nil {
		return err
	}
	block, err := aes.NewCipher(a.key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return err
	}
	data := gcm.Seal(nil, nonce, plain, []byte("ServLab SFClient vault v1"))
	// Keep the original salt so the existing master password derives the same key.
	b, err := os.ReadFile(a.vaultPath)
	if err != nil {
		return err
	}
	var old vaultEnvelope
	if err = json.Unmarshal(b, &old); err != nil {
		return err
	}
	env := vaultEnvelope{Version: 1, Salt: old.Salt, Nonce: base64.StdEncoding.EncodeToString(nonce), Data: base64.StdEncoding.EncodeToString(data)}
	encoded, err := json.MarshalIndent(env, "", "  ")
	if err != nil {
		return err
	}
	tmp := a.vaultPath + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
	if err != nil {
		return err
	}
	if _, err = f.Write(encoded); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err = f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err = f.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, a.vaultPath)
}
func (a *App) LockVault() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	for id, s := range a.sessions {
		_ = s.session.Close()
		_ = s.client.Close()
		delete(a.sessions, id)
	}
	zero(a.key)
	a.key = nil
	a.unlocked = false
	a.vault = vaultData{Hosts: []Host{}}
	return nil
}
func (a *App) VaultStatus() map[string]interface{} {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return map[string]interface{}{"unlocked": a.unlocked, "path": a.vaultPath, "defaultPath": a.DefaultVaultPath()}
}
func (a *App) ListHosts() ([]Host, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if err := a.ensureUnlocked(); err != nil {
		return nil, err
	}
	out := append([]Host(nil), a.vault.Hosts...)
	for i := range out {
		out[i].Password = ""
		out[i].PrivateKey = ""
		out[i].KeyPassphrase = ""
	}
	return out, nil
}
func (a *App) GetHost(id string) (Host, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if err := a.ensureUnlocked(); err != nil {
		return Host{}, err
	}
	for _, h := range a.vault.Hosts {
		if h.ID == id {
			return h, nil
		}
	}
	return Host{}, errors.New("сервер не найден")
}
func (a *App) SaveHost(h Host) (Host, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.ensureUnlocked(); err != nil {
		return Host{}, err
	}
	h.Name = strings.TrimSpace(h.Name)
	h.Address = strings.TrimSpace(h.Address)
	h.Username = strings.TrimSpace(h.Username)
	if h.Name == "" || h.Address == "" || h.Username == "" {
		return Host{}, errors.New("заполните имя, адрес и пользователя")
	}
	if h.Port < 1 || h.Port > 65535 {
		h.Port = 22
	}
	if h.AuthType != "key" {
		h.AuthType = "password"
	}
	if h.AuthType == "password" && h.Password == "" {
		return Host{}, errors.New("укажите пароль для password-аутентификации")
	}
	if h.AuthType == "key" && h.PrivateKey == "" {
		return Host{}, errors.New("вставьте приватный SSH-ключ")
	}
	if h.ID == "" {
		h.ID = randomID()
		h.CreatedAt = time.Now().Format(time.RFC3339)
	}
	found := false
	for i := range a.vault.Hosts {
		if a.vault.Hosts[i].ID == h.ID {
			h.Fingerprint = a.vault.Hosts[i].Fingerprint
			a.vault.Hosts[i] = h
			found = true
			break
		}
	}
	if !found {
		a.vault.Hosts = append(a.vault.Hosts, h)
	}
	if err := a.save(); err != nil {
		return Host{}, err
	}
	return h, nil
}
func (a *App) DeleteHost(id string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.ensureUnlocked(); err != nil {
		return err
	}
	for i, h := range a.vault.Hosts {
		if h.ID == id {
			a.vault.Hosts = append(a.vault.Hosts[:i], a.vault.Hosts[i+1:]...)
			return a.save()
		}
	}
	return errors.New("сервер не найден")
}
func keyPairSummary(pair SSHKeyPair) SSHKeyPairInfo {
	public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(pair.PublicKey))
	fingerprint := ""
	if err == nil {
		fingerprint = ssh.FingerprintSHA256(public)
	}
	return SSHKeyPairInfo{ID: pair.ID, Name: pair.Name, Algorithm: pair.Algorithm, Comment: pair.Comment, Fingerprint: fingerprint, CreatedAt: pair.CreatedAt}
}

func (a *App) ListKeyPairs() ([]SSHKeyPairInfo, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if err := a.ensureUnlocked(); err != nil {
		return nil, err
	}
	out := make([]SSHKeyPairInfo, 0, len(a.vault.KeyPairs))
	for _, pair := range a.vault.KeyPairs {
		out = append(out, keyPairSummary(pair))
	}
	return out, nil
}

func (a *App) GetKeyPair(id string) (SSHKeyPair, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if err := a.ensureUnlocked(); err != nil {
		return SSHKeyPair{}, err
	}
	for _, pair := range a.vault.KeyPairs {
		if pair.ID == id {
			return pair, nil
		}
	}
	return SSHKeyPair{}, errors.New("SSH-ключ не найден")
}

func (a *App) SaveKeyPair(pair SSHKeyPair) (SSHKeyPairInfo, error) {
	pair.Name = strings.TrimSpace(pair.Name)
	pair.Comment = strings.TrimSpace(pair.Comment)
	if pair.Name == "" || pair.PrivateKey == "" || pair.PublicKey == "" {
		return SSHKeyPairInfo{}, errors.New("укажите имя и оба ключа")
	}
	var signer ssh.Signer
	var err error
	if pair.Passphrase != "" {
		signer, err = ssh.ParsePrivateKeyWithPassphrase([]byte(pair.PrivateKey), []byte(pair.Passphrase))
	} else {
		signer, err = ssh.ParsePrivateKey([]byte(pair.PrivateKey))
	}
	if err != nil {
		return SSHKeyPairInfo{}, fmt.Errorf("не удалось прочитать приватный ключ: %w", err)
	}
	public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(pair.PublicKey))
	if err != nil {
		return SSHKeyPairInfo{}, fmt.Errorf("не удалось прочитать публичный ключ: %w", err)
	}
	if subtle.ConstantTimeCompare(signer.PublicKey().Marshal(), public.Marshal()) != 1 {
		return SSHKeyPairInfo{}, errors.New("публичный и приватный ключи не совпадают")
	}
	if pair.Algorithm == "" {
		pair.Algorithm = signer.PublicKey().Type()
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.ensureUnlocked(); err != nil {
		return SSHKeyPairInfo{}, err
	}
	if pair.ID == "" {
		pair.ID = randomID()
		pair.CreatedAt = time.Now().Format(time.RFC3339)
	}
	updated := false
	for i := range a.vault.KeyPairs {
		if a.vault.KeyPairs[i].ID == pair.ID {
			a.vault.KeyPairs[i] = pair
			updated = true
			break
		}
	}
	if !updated {
		a.vault.KeyPairs = append(a.vault.KeyPairs, pair)
	}
	if err := a.save(); err != nil {
		return SSHKeyPairInfo{}, err
	}
	return keyPairSummary(pair), nil
}

func (a *App) DeleteKeyPair(id string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.ensureUnlocked(); err != nil {
		return err
	}
	for i, pair := range a.vault.KeyPairs {
		if pair.ID == id {
			a.vault.KeyPairs = append(a.vault.KeyPairs[:i], a.vault.KeyPairs[i+1:]...)
			return a.save()
		}
	}
	return errors.New("SSH-ключ не найден")
}

func (a *App) ConnectHost(id string) (string, error) {
	h, err := a.hostSecret(id)
	if err != nil {
		return "", err
	}
	client, err := a.dial(h)
	if err != nil {
		return "", err
	}
	sess, err := client.NewSession()
	if err != nil {
		_ = client.Close()
		return "", err
	}
	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		_ = client.Close()
		return "", err
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		_ = client.Close()
		return "", err
	}
	stderr, err := sess.StderrPipe()
	if err != nil {
		_ = sess.Close()
		_ = client.Close()
		return "", err
	}
	modes := ssh.TerminalModes{ssh.ECHO: 1, ssh.TTY_OP_ISPEED: 14400, ssh.TTY_OP_OSPEED: 14400}
	if err = sess.RequestPty("xterm-256color", 40, 120, modes); err != nil {
		_ = sess.Close()
		_ = client.Close()
		return "", err
	}
	if err = sess.Shell(); err != nil {
		_ = sess.Close()
		_ = client.Close()
		return "", err
	}
	sid := randomID()
	a.mu.Lock()
	a.sessions[sid] = &shellSession{client: client, session: sess, stdin: stdin}
	a.mu.Unlock()
	go a.pipeOutput(sid, stdout)
	go a.pipeOutput(sid, stderr)
	go func() {
		_ = sess.Wait()
		a.mu.Lock()
		delete(a.sessions, sid)
		a.mu.Unlock()
		_ = client.Close()
		runtime.EventsEmit(a.ctx, "ssh:closed", sid)
	}()
	return sid, nil
}
func (a *App) pipeOutput(id string, r io.Reader) {
	buf := make([]byte, 4096)
	pending := make([]byte, 0, 4)
	emit := func(data []byte) {
		if len(data) == 0 {
			return
		}
		text := strings.ToValidUTF8(string(data), "\uFFFD")
		runtime.EventsEmit(a.ctx, "ssh:output", map[string]string{"id": id, "text": text})
	}
	for {
		n, err := r.Read(buf)
		if n > 0 {
			pending = append(pending, buf[:n]...)
			cut := completeUTF8Prefix(pending)
			emit(pending[:cut])
			pending = append(pending[:0], pending[cut:]...)
		}
		if err != nil {
			emit(pending)
			return
		}
	}
}

// completeUTF8Prefix keeps a possibly split UTF-8 rune for the next SSH read.
func completeUTF8Prefix(data []byte) int {
	if len(data) == 0 {
		return 0
	}
	i := len(data) - 1
	for i >= 0 && data[i]&0xC0 == 0x80 {
		i--
	}
	if i < 0 {
		return len(data)
	}
	lead := data[i]
	want := 1
	switch {
	case lead >= 0xC2 && lead <= 0xDF:
		want = 2
	case lead >= 0xE0 && lead <= 0xEF:
		want = 3
	case lead >= 0xF0 && lead <= 0xF4:
		want = 4
	}
	if len(data)-i < want {
		return i
	}
	return len(data)
}
func (a *App) SendInput(id, text string) error {
	a.mu.RLock()
	s := a.sessions[id]
	a.mu.RUnlock()
	if s == nil {
		return errors.New("SSH-сессия закрыта")
	}
	_, err := io.WriteString(s.stdin, text)
	return err
}
func (a *App) ResizeTerminal(id string, cols, rows int) error {
	a.mu.RLock()
	s := a.sessions[id]
	a.mu.RUnlock()
	if s == nil {
		return errors.New("SSH-сессия закрыта")
	}
	if cols < 20 {
		cols = 20
	}
	if rows < 5 {
		rows = 5
	}
	return s.session.WindowChange(rows, cols)
}
func (a *App) CloseSession(id string) error {
	a.mu.Lock()
	s := a.sessions[id]
	delete(a.sessions, id)
	a.mu.Unlock()
	if s == nil {
		return nil
	}
	_ = s.session.Close()
	return s.client.Close()
}
func (a *App) hostSecret(id string) (Host, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if err := a.ensureUnlocked(); err != nil {
		return Host{}, err
	}
	for _, h := range a.vault.Hosts {
		if h.ID == id {
			return h, nil
		}
	}
	return Host{}, errors.New("сервер не найден")
}
func (a *App) authMethods(h Host) ([]ssh.AuthMethod, error) {
	if h.AuthType == "key" {
		var signer ssh.Signer
		var err error
		if h.KeyPassphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase([]byte(h.PrivateKey), []byte(h.KeyPassphrase))
		} else {
			signer, err = ssh.ParsePrivateKey([]byte(h.PrivateKey))
		}
		if err != nil {
			return nil, fmt.Errorf("ошибка чтения приватного ключа: %w", err)
		}
		return []ssh.AuthMethod{ssh.PublicKeys(signer)}, nil
	}
	return []ssh.AuthMethod{ssh.Password(h.Password)}, nil
}
func (a *App) dial(h Host) (*ssh.Client, error) {
	auth, err := a.authMethods(h)
	if err != nil {
		return nil, err
	}
	addr := net.JoinHostPort(h.Address, fmt.Sprint(h.Port))
	seenFingerprint := ""
	config := &ssh.ClientConfig{User: h.Username, Auth: auth, Timeout: 12 * time.Second, HostKeyCallback: func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		finger := ssh.FingerprintSHA256(key)
		seenFingerprint = finger
		if h.Fingerprint != "" && subtle.ConstantTimeCompare([]byte(h.Fingerprint), []byte(finger)) != 1 {
			return fmt.Errorf("SSH host key changed: ожидался %s, получен %s", h.Fingerprint, finger)
		}
		return nil
	}}
	client, err := ssh.Dial("tcp", addr, config)
	if err != nil {
		return nil, fmt.Errorf("SSH-подключение не удалось: %w", err)
	}
	if h.Fingerprint == "" && seenFingerprint != "" {
		if e := a.setFingerprint(h.ID, seenFingerprint); e != nil {
			_ = client.Close()
			return nil, e
		}
	}
	return client, nil
}
func (a *App) setFingerprint(id, fingerprint string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	for i := range a.vault.Hosts {
		if a.vault.Hosts[i].ID == id {
			a.vault.Hosts[i].Fingerprint = fingerprint
			return a.save()
		}
	}
	return nil
}
func (a *App) SFTPList(id, path string) ([]map[string]interface{}, error) {
	h, err := a.hostSecret(id)
	if err != nil {
		return nil, err
	}
	client, err := a.dial(h)
	if err != nil {
		return nil, err
	}
	defer client.Close()
	s, err := sftp.NewClient(client)
	if err != nil {
		return nil, err
	}
	defer s.Close()
	if path == "" {
		path = "."
	}
	entries, err := s.ReadDir(path)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]interface{}, 0, len(entries))
	for _, e := range entries {
		kind := "file"
		if e.IsDir() {
			kind = "directory"
		}
		out = append(out, map[string]interface{}{"name": e.Name(), "type": kind, "size": e.Size(), "mode": int64(e.Mode().Perm()), "permissions": e.Mode().String(), "modified": e.ModTime().Format(time.RFC3339)})
	}
	return out, nil
}
func (a *App) SFTPDownloadDirectory(id, remote string) (string, error) {
	h, err := a.hostSecret(id)
	if err != nil {
		return "", err
	}
	client, err := a.dial(h)
	if err != nil {
		return "", err
	}
	defer client.Close()
	s, err := sftp.NewClient(client)
	if err != nil {
		return "", err
	}
	defer s.Close()
	info, err := s.Stat(remote)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("выбранный путь не является папкой")
	}
	rootName := path.Base(path.Clean(remote))
	if rootName == "." || rootName == "/" || rootName == "" {
		rootName = "folder"
	}
	output, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:                "Скачать папку как ZIP",
		DefaultFilename:      rootName + ".zip",
		CanCreateDirectories: true,
		Filters:              []runtime.FileFilter{{DisplayName: "ZIP-архив (*.zip)", Pattern: "*.zip"}},
	})
	if err != nil || output == "" {
		return output, err
	}
	local, err := os.Create(output)
	if err != nil {
		return "", err
	}
	archive := zip.NewWriter(local)
	var addTree func(remotePath, archivePath string, fileInfo os.FileInfo) error
	addTree = func(remotePath, archivePath string, fileInfo os.FileInfo) error {
		if fileInfo.Mode()&os.ModeSymlink != 0 || (!fileInfo.IsDir() && !fileInfo.Mode().IsRegular()) {
			return nil
		}
		header, err := zip.FileInfoHeader(fileInfo)
		if err != nil {
			return err
		}
		header.Name = filepath.ToSlash(archivePath)
		if fileInfo.IsDir() {
			header.Name += "/"
			header.Method = zip.Store
			if _, err := archive.CreateHeader(header); err != nil {
				return err
			}
			children, err := s.ReadDir(remotePath)
			if err != nil {
				return err
			}
			for _, child := range children {
				if child.Name() == "." || child.Name() == ".." {
					continue
				}
				childRemote := path.Join(remotePath, child.Name())
				childArchive := path.Join(archivePath, strings.ReplaceAll(child.Name(), "\\", "_"))
				if err := addTree(childRemote, childArchive, child); err != nil {
					return err
				}
			}
			return nil
		}
		header.Method = zip.Deflate
		entry, err := archive.CreateHeader(header)
		if err != nil {
			return err
		}
		remoteFile, err := s.Open(remotePath)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(entry, remoteFile)
		closeErr := remoteFile.Close()
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	}
	rootInfo, err := s.Stat(remote)
	if err == nil {
		err = addTree(remote, rootName, rootInfo)
	}
	archiveErr := archive.Close()
	localErr := local.Close()
	if err != nil {
		_ = os.Remove(output)
		return "", err
	}
	if archiveErr != nil {
		_ = os.Remove(output)
		return "", archiveErr
	}
	if localErr != nil {
		_ = os.Remove(output)
		return "", localErr
	}
	return output, nil
}

func (a *App) GenerateSSHKeyPair(algorithm, passphrase, comment string) (map[string]string, error) {
	if strings.TrimSpace(comment) == "" {
		comment = "ServLab SFClient"
	}
	var privateKey interface{}
	switch strings.ToLower(strings.TrimSpace(algorithm)) {
	case "ed25519":
		_, key, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return nil, err
		}
		privateKey = key
	case "rsa":
		key, err := rsa.GenerateKey(rand.Reader, 3072)
		if err != nil {
			return nil, err
		}
		privateKey = key
	default:
		return nil, errors.New("неподдерживаемый алгоритм SSH-ключа")
	}
	var block *pem.Block
	var err error
	if passphrase == "" {
		block, err = ssh.MarshalPrivateKey(privateKey, comment)
	} else {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(privateKey, comment, []byte(passphrase))
	}
	if err != nil {
		return nil, err
	}
	signer, err := ssh.NewSignerFromKey(privateKey)
	if err != nil {
		return nil, err
	}
	publicKey := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey())))
	if safeComment := strings.Join(strings.Fields(comment), " "); safeComment != "" {
		publicKey += " " + safeComment
	}
	return map[string]string{
		"privateKey": string(pem.EncodeToMemory(block)),
		"publicKey":  publicKey + "\n",
	}, nil
}

func (a *App) SFTPDownload(id, remote string) (string, error) {
	h, err := a.hostSecret(id)
	if err != nil {
		return "", err
	}
	client, err := a.dial(h)
	if err != nil {
		return "", err
	}
	defer client.Close()
	s, err := sftp.NewClient(client)
	if err != nil {
		return "", err
	}
	defer s.Close()
	f, err := s.Open(remote)
	if err != nil {
		return "", err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", err
	}
	if info.Size() > 50<<20 {
		return "", errors.New("файл больше лимита 50 МБ")
	}
	b, err := io.ReadAll(io.LimitReader(f, 50<<20))
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(b), nil
}
func (a *App) SFTPUpload(id, remote, data string) error {
	h, err := a.hostSecret(id)
	if err != nil {
		return err
	}
	b, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return err
	}
	if len(b) > 50<<20 {
		return errors.New("файл больше лимита 50 МБ")
	}
	client, err := a.dial(h)
	if err != nil {
		return err
	}
	defer client.Close()
	s, err := sftp.NewClient(client)
	if err != nil {
		return err
	}
	defer s.Close()
	f, err := s.Create(remote)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(b)
	return err
}

const maxSFTPStreamUpload int64 = 10 << 30
const maxSFTPChunkBytes = 1 << 20

func (a *App) SFTPUploadStart(id, remote string, total int64) (string, error) {
	if total < 0 || total > maxSFTPStreamUpload {
		return "", errors.New("размер файла должен быть не больше 10 ГБ")
	}
	h, err := a.hostSecret(id)
	if err != nil {
		return "", err
	}
	client, err := a.dial(h)
	if err != nil {
		return "", err
	}
	sftpClient, err := sftp.NewClient(client)
	if err != nil {
		_ = client.Close()
		return "", err
	}
	file, err := sftpClient.Create(remote)
	if err != nil {
		_ = sftpClient.Close()
		_ = client.Close()
		return "", err
	}
	transferID := randomID()
	transfer := &sftpUploadTransfer{client: client, sftp: sftpClient, file: file, remote: remote, total: total}
	a.uploadMu.Lock()
	a.uploads[transferID] = transfer
	a.uploadMu.Unlock()
	a.emitSFTPUploadProgress(transferID, transfer, false)
	return transferID, nil
}

func (a *App) SFTPUploadChunk(transferID, encodedChunk string) (int64, error) {
	chunk, err := base64.StdEncoding.DecodeString(encodedChunk)
	if err != nil {
		return 0, err
	}
	if len(chunk) > maxSFTPChunkBytes {
		return 0, errors.New("часть загрузки превышает 1 МБ")
	}
	a.uploadMu.Lock()
	transfer := a.uploads[transferID]
	if transfer == nil {
		a.uploadMu.Unlock()
		return 0, errors.New("загрузка уже закрыта")
	}
	transfer.mu.Lock()
	a.uploadMu.Unlock()
	defer transfer.mu.Unlock()
	if transfer.written+int64(len(chunk)) > transfer.total {
		return transfer.written, errors.New("получено больше данных, чем размер файла")
	}
	n, err := transfer.file.Write(chunk)
	if err != nil {
		return transfer.written, err
	}
	if n != len(chunk) {
		return transfer.written, io.ErrShortWrite
	}
	transfer.written += int64(n)
	a.emitSFTPUploadProgress(transferID, transfer, false)
	return transfer.written, nil
}

func (a *App) SFTPUploadFinish(transferID string) error {
	a.uploadMu.Lock()
	transfer := a.uploads[transferID]
	if transfer == nil {
		a.uploadMu.Unlock()
		return errors.New("загрузка уже закрыта")
	}
	transfer.mu.Lock()
	if transfer.written != transfer.total {
		written, total := transfer.written, transfer.total
		transfer.mu.Unlock()
		a.uploadMu.Unlock()
		return fmt.Errorf("неполная загрузка: записано %d из %d байт", written, total)
	}
	delete(a.uploads, transferID)
	a.uploadMu.Unlock()
	fileErr := transfer.file.Close()
	_ = transfer.sftp.Close()
	_ = transfer.client.Close()
	transfer.mu.Unlock()
	if fileErr != nil {
		return fileErr
	}
	a.emitSFTPUploadProgress(transferID, transfer, true)
	return nil
}

func (a *App) SFTPUploadCancel(transferID string) error {
	a.uploadMu.Lock()
	transfer := a.uploads[transferID]
	if transfer == nil {
		a.uploadMu.Unlock()
		return nil
	}
	transfer.mu.Lock()
	delete(a.uploads, transferID)
	a.uploadMu.Unlock()
	_ = transfer.file.Close()
	_ = transfer.sftp.Remove(transfer.remote)
	_ = transfer.sftp.Close()
	_ = transfer.client.Close()
	transfer.mu.Unlock()
	return nil
}

func (a *App) emitSFTPUploadProgress(transferID string, transfer *sftpUploadTransfer, done bool) {
	percent := 0
	if transfer.total > 0 {
		percent = int(transfer.written * 100 / transfer.total)
	}
	if done {
		percent = 100
	}
	runtime.EventsEmit(a.ctx, "sftp:upload-progress", map[string]interface{}{
		"id": transferID, "path": transfer.remote, "bytes": transfer.written,
		"total": transfer.total, "percent": percent, "done": done,
	})
}

func (a *App) SFTPMkdirAll(id, remote string) error {
	h, err := a.hostSecret(id)
	if err != nil {
		return err
	}
	client, err := a.dial(h)
	if err != nil {
		return err
	}
	defer client.Close()
	s, err := sftp.NewClient(client)
	if err != nil {
		return err
	}
	defer s.Close()
	return s.MkdirAll(remote)
}

func (a *App) SFTPDelete(id, remote string) error {
	h, err := a.hostSecret(id)
	if err != nil {
		return err
	}
	client, err := a.dial(h)
	if err != nil {
		return err
	}
	defer client.Close()
	s, err := sftp.NewClient(client)
	if err != nil {
		return err
	}
	defer s.Close()
	return s.Remove(remote)
}

func (a *App) SFTPChmod(id, remote string, mode int64) error {
	h, err := a.hostSecret(id)
	if err != nil {
		return err
	}
	client, err := a.dial(h)
	if err != nil {
		return err
	}
	defer client.Close()
	s, err := sftp.NewClient(client)
	if err != nil {
		return err
	}
	defer s.Close()
	return s.Chmod(remote, os.FileMode(mode&0777))
}

// OpenSFTPFileWithOS downloads a remote file to the local temp folder and opens
// the platform's application chooser (Windows) or default file handler.
func (a *App) OpenSFTPFileWithOS(id, remote string) (string, error) {
	encoded, err := a.SFTPDownload(id, remote)
	if err != nil {
		return "", err
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", err
	}
	dir := filepath.Join(os.TempDir(), "ServLab-SFClient")
	if err = os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	base := filepath.Base(remote)
	ext := filepath.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	stem = strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, stem)
	if stem == "" {
		stem = "remote-file"
	}
	ext = strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '.' {
			return r
		}
		return '_'
	}, ext)
	f, err := os.CreateTemp(dir, stem+"-*"+ext)
	if err != nil {
		return "", err
	}
	localPath := f.Name()
	if _, err = f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(localPath)
		return "", err
	}
	if err = f.Close(); err != nil {
		_ = os.Remove(localPath)
		return "", err
	}
	var cmd *exec.Cmd
	switch goruntime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32.exe", "shell32.dll,OpenAs_RunDLL", localPath)
	case "darwin":
		cmd = exec.Command("open", localPath)
	default:
		cmd = exec.Command("xdg-open", localPath)
	}
	if err = cmd.Start(); err != nil {
		return "", fmt.Errorf("файл скачан в %s, но не удалось открыть системный выбор приложения: %w", localPath, err)
	}
	go func() { _ = cmd.Wait() }()
	return localPath, nil
}
func randomID() string {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return base64.RawURLEncoding.EncodeToString(b)
}
func zero(b []byte) {
	for i := range b {
		b[i] = 0
	}
}
