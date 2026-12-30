#include "net.h"

#include <Arduino.h>
#include <NetworkClientSecure.h>
#include <WiFi.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>

#if __has_include("secrets.h")
#include "secrets.h"
#endif
#ifndef WIFI_SSID
#define WIFI_SSID "CHANGE_ME"
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD "CHANGE_ME"
#endif
#ifndef XTAL_API_KEY
#define XTAL_API_KEY "CHANGE_ME"
#endif

namespace xtal {
namespace {

constexpr char kHost[] = "xtal-market.com";
constexpr char kHeaders[] =
    " HTTP/1.1\r\n"
    "Host: xtal-market.com\r\n"
    "Authorization: Bearer " XTAL_API_KEY "\r\n"
    "Accept: application/json\r\n"
    "Accept-Encoding: identity\r\n"
    "User-Agent: xtal-m5stack\r\n";

constexpr uint32_t kPollMs = 5000;
constexpr uint32_t kSlowPollMs = 30000;
constexpr uint32_t kWifiRetryMs = 30000;
constexpr int32_t kConnectMs = 8000;
constexpr unsigned long kHandshakeSeconds = 10;
constexpr uint32_t kResponseMs = 8000;  // for the whole answer, so a server that trickles bytes cannot hold us
constexpr uint32_t kAnswerMs = 20000;   // the same for a question: XTAL gives Claude up to 14 seconds
constexpr size_t kMaxBody = 32 * 1024;

constexpr uint32_t kQuestionsMs = 10 * 60000;  // how long a list of questions or a set of chatter lines is used
constexpr uint32_t kLinesMs = 3 * 60000;
constexpr uint32_t kExtrasRetryMs = 15000;

// Bytes. ESP-IDF's own HTTPS examples use 8 KB. This adds half again for the RSA-4096 links in our chain and for
// parsing. The large buffers and wallets below are static, not on this stack.
constexpr uint32_t kStackSize = 12 * 1024;

// The roots we trust: the current issuer and one likely replacement, so a change of issuer does not break the device.
// The framework checks the chain and the host name, but its TLS library is built without date checks
// (MBEDTLS_HAVE_TIME_DATE is off). So the clock is not needed, and an expired certificate would be accepted.
constexpr char kRoots[] =
    // ISRG Root X1: Let's Encrypt, RSA. Signs the chain in use today. Expires 2035-06-04.
    // SHA-256 96BCEC06264976F37460779ACF28C5A7CFE8A3C0AAE11A8FFCEE05C0BDDF08C6
    R"(-----BEGIN CERTIFICATE-----
MIIFazCCA1OgAwIBAgIRAIIQz7DSQONZRGPgu2OCiwAwDQYJKoZIhvcNAQELBQAw
TzELMAkGA1UEBhMCVVMxKTAnBgNVBAoTIEludGVybmV0IFNlY3VyaXR5IFJlc2Vh
cmNoIEdyb3VwMRUwEwYDVQQDEwxJU1JHIFJvb3QgWDEwHhcNMTUwNjA0MTEwNDM4
WhcNMzUwNjA0MTEwNDM4WjBPMQswCQYDVQQGEwJVUzEpMCcGA1UEChMgSW50ZXJu
ZXQgU2VjdXJpdHkgUmVzZWFyY2ggR3JvdXAxFTATBgNVBAMTDElTUkcgUm9vdCBY
MTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIBAK3oJHP0FDfzm54rVygc
h77ct984kIxuPOZXoHj3dcKi/vVqbvYATyjb3miGbESTtrFj/RQSa78f0uoxmyF+
0TM8ukj13Xnfs7j/EvEhmkvBioZxaUpmZmyPfjxwv60pIgbz5MDmgK7iS4+3mX6U
A5/TR5d8mUgjU+g4rk8Kb4Mu0UlXjIB0ttov0DiNewNwIRt18jA8+o+u3dpjq+sW
T8KOEUt+zwvo/7V3LvSye0rgTBIlDHCNAymg4VMk7BPZ7hm/ELNKjD+Jo2FR3qyH
B5T0Y3HsLuJvW5iB4YlcNHlsdu87kGJ55tukmi8mxdAQ4Q7e2RCOFvu396j3x+UC
B5iPNgiV5+I3lg02dZ77DnKxHZu8A/lJBdiB3QW0KtZB6awBdpUKD9jf1b0SHzUv
KBds0pjBqAlkd25HN7rOrFleaJ1/ctaJxQZBKT5ZPt0m9STJEadao0xAH0ahmbWn
OlFuhjuefXKnEgV4We0+UXgVCwOPjdAvBbI+e0ocS3MFEvzG6uBQE3xDk3SzynTn
jh8BCNAw1FtxNrQHusEwMFxIt4I7mKZ9YIqioymCzLq9gwQbooMDQaHWBfEbwrbw
qHyGO0aoSCqI3Haadr8faqU9GY/rOPNk3sgrDQoo//fb4hVC1CLQJ13hef4Y53CI
rU7m2Ys6xt0nUW7/vGT1M0NPAgMBAAGjQjBAMA4GA1UdDwEB/wQEAwIBBjAPBgNV
HRMBAf8EBTADAQH/MB0GA1UdDgQWBBR5tFnme7bl5AFzgAiIyBpY9umbbjANBgkq
hkiG9w0BAQsFAAOCAgEAVR9YqbyyqFDQDLHYGmkgJykIrGF1XIpu+ILlaS/V9lZL
ubhzEFnTIZd+50xx+7LSYK05qAvqFyFWhfFQDlnrzuBZ6brJFe+GnY+EgPbk6ZGQ
3BebYhtF8GaV0nxvwuo77x/Py9auJ/GpsMiu/X1+mvoiBOv/2X/qkSsisRcOj/KK
NFtY2PwByVS5uCbMiogziUwthDyC3+6WVwW6LLv3xLfHTjuCvjHIInNzktHCgKQ5
ORAzI4JMPJ+GslWYHb4phowim57iaztXOoJwTdwJx4nLCgdNbOhdjsnvzqvHu7Ur
TkXWStAmzOVyyghqpZXjFaH3pO3JLF+l+/+sKAIuvtd7u+Nxe5AW0wdeRlN8NwdC
jNPElpzVmbUq4JUagEiuTDkHzsxHpFKVK7q4+63SM1N95R1NbdWhscdCb+ZAJzVc
oyi3B43njTOQ5yOf+1CceWxG1bQVs5ZufpsMljq4Ui0/1lvh+wjChP4kqKOJ2qxq
4RgqsahDYVvTH9w7jXbyLeiNdd8XM2w9U/t7y0Ff/9yi0GE44Za4rF2LN9d11TPA
mRGunUHBcnWEvgJBQl9nJEiU0Zsnvgc/ubhPgXRR4Xq37Z0j4r7g1SgEEzwxA57d
emyPxgcYxn/eR44/KJ4EBs+lVDR3veyJm+kXQ99b21/+jh5Xos1AnX5iItreGCc=
-----END CERTIFICATE-----
)"
    // ISRG Root X2: Let's Encrypt, ECDSA. Expires 2040-09-17.
    // SHA-256 69729B8E15A86EFC177A57AFB7171DFC64ADD28C2FCA8CF1507E34453CCB1470
    R"(-----BEGIN CERTIFICATE-----
MIICGzCCAaGgAwIBAgIQQdKd0XLq7qeAwSxs6S+HUjAKBggqhkjOPQQDAzBPMQsw
CQYDVQQGEwJVUzEpMCcGA1UEChMgSW50ZXJuZXQgU2VjdXJpdHkgUmVzZWFyY2gg
R3JvdXAxFTATBgNVBAMTDElTUkcgUm9vdCBYMjAeFw0yMDA5MDQwMDAwMDBaFw00
MDA5MTcxNjAwMDBaME8xCzAJBgNVBAYTAlVTMSkwJwYDVQQKEyBJbnRlcm5ldCBT
ZWN1cml0eSBSZXNlYXJjaCBHcm91cDEVMBMGA1UEAxMMSVNSRyBSb290IFgyMHYw
EAYHKoZIzj0CAQYFK4EEACIDYgAEzZvVn4CDCuwJSvMWSj5cz3es3mcFDR0HttwW
+1qLFNvicWDEukWVEYmO6gbf9yoWHKS5xcUy4APgHoIYOIvXRdgKam7mAHf7AlF9
ItgKbppbd9/w+kHsOdx1ymgHDB/qo0IwQDAOBgNVHQ8BAf8EBAMCAQYwDwYDVR0T
AQH/BAUwAwEB/zAdBgNVHQ4EFgQUfEKWrt5LSDv6kviejM9ti6lyN5UwCgYIKoZI
zj0EAwMDaAAwZQIwe3lORlCEwkSHRhtFcP9Ymd70/aTSVaYgLXTWNLxBo1BfASdW
tL4ndQavEi51mI38AjEAi/V3bNTIZargCyzuFJ0nN6T5U6VR5CmD1/iQMVtCnwr1
/q4AaOeMSQ+2b1tbFfLn
-----END CERTIFICATE-----
)"
    // GTS Root R1: Google Trust Services, RSA. Expires 2036-06-22.
    // SHA-256 D947432ABDE7B7FA90FC2E6B59101B1280E0E1C7E4E40FA3C6887FFF57A7F4CF
    R"(-----BEGIN CERTIFICATE-----
MIIFVzCCAz+gAwIBAgINAgPlk28xsBNJiGuiFzANBgkqhkiG9w0BAQwFADBHMQsw
CQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEU
MBIGA1UEAxMLR1RTIFJvb3QgUjEwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAw
MDAwWjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZp
Y2VzIExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjEwggIiMA0GCSqGSIb3DQEBAQUA
A4ICDwAwggIKAoICAQC2EQKLHuOhd5s73L+UPreVp0A8of2C+X0yBoJx9vaMf/vo
27xqLpeXo4xL+Sv2sfnOhB2x+cWX3u+58qPpvBKJXqeqUqv4IyfLpLGcY9vXmX7w
Cl7raKb0xlpHDU0QM+NOsROjyBhsS+z8CZDfnWQpJSMHobTSPS5g4M/SCYe7zUjw
TcLCeoiKu7rPWRnWr4+wB7CeMfGCwcDfLqZtbBkOtdh+JhpFAz2weaSUKK0Pfybl
qAj+lug8aJRT7oM6iCsVlgmy4HqMLnXWnOunVmSPlk9orj2XwoSPwLxAwAtcvfaH
szVsrBhQf4TgTM2S0yDpM7xSma8ytSmzJSq0SPly4cpk9+aCEI3oncKKiPo4Zor8
Y/kB+Xj9e1x3+naH+uzfsQ55lVe0vSbv1gHR6xYKu44LtcXFilWr06zqkUspzBmk
MiVOKvFlRNACzqrOSbTqn3yDsEB750Orp2yjj32JgfpMpf/VjsPOS+C12LOORc92
wO1AK/1TD7Cn1TsNsYqiA94xrcx36m97PtbfkSIS5r762DL8EGMUUXLeXdYWk70p
aDPvOmbsB4om3xPXV2V4J95eSRQAogB/mqghtqmxlbCluQ0WEdrHbEg8QOB+DVrN
VjzRlwW5y0vtOUucxD/SVRNuJLDWcfr0wbrM7Rv1/oFB2ACYPTrIrnqYNxgFlQID
AQABo0IwQDAOBgNVHQ8BAf8EBAMCAYYwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4E
FgQU5K8rJnEaK0gnhS9SZizv8IkTcT4wDQYJKoZIhvcNAQEMBQADggIBAJ+qQibb
C5u+/x6Wki4+omVKapi6Ist9wTrYggoGxval3sBOh2Z5ofmmWJyq+bXmYOfg6LEe
QkEzCzc9zolwFcq1JKjPa7XSQCGYzyI0zzvFIoTgxQ6KfF2I5DUkzps+GlQebtuy
h6f88/qBVRRiClmpIgUxPoLW7ttXNLwzldMXG+gnoot7TiYaelpkttGsN/H9oPM4
7HLwEXWdyzRSjeZ2axfG34arJ45JK3VmgRAhpuo+9K4l/3wV3s6MJT/KYnAK9y8J
ZgfIPxz88NtFMN9iiMG1D53Dn0reWVlHxYciNuaCp+0KueIHoI17eko8cdLiA6Ef
MgfdG+RCzgwARWGAtQsgWSl4vflVy2PFPEz0tv/bal8xa5meLMFrUKTX5hgUvYU/
Z6tGn6D/Qqc6f1zLXbBwHSs09dR2CQzreExZBfMzQsNhFRAbd03OIozUhfJFfbdT
6u9AWpQKXCBfTkBdYiJ23//OYb2MI3jSNwLgjt7RETeJ9r/tSQdirpLsQBqvFAnZ
0E6yove+7u7Y/9waLd64NnHi/Hm3lCXRSHNboTXns5lndcEZOitHTtNCjv0xyBZm
2tIMPNuzjsmhDYAPexZ3FL//2wmUspO8IFgV6dtxQ/PeEMMA3KgqlbbC1j+Qa3bb
bP6MvPJwNQzcmRk13NfIRmPVNnGuV/u3gm3c
-----END CERTIFICATE-----
)"
    // GTS Root R4: Google Trust Services, ECDSA. Expires 2036-06-22.
    // SHA-256 349DFA4058C5E263123B398AE795573C4E1313C83FE68F93556CD5E8031B3C7D
    R"(-----BEGIN CERTIFICATE-----
MIICCTCCAY6gAwIBAgINAgPlwGjvYxqccpBQUjAKBggqhkjOPQQDAzBHMQswCQYD
VQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIG
A1UEAxMLR1RTIFJvb3QgUjQwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAwMDAw
WjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2Vz
IExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjQwdjAQBgcqhkjOPQIBBgUrgQQAIgNi
AATzdHOnaItgrkO4NcWBMHtLSZ37wWHO5t5GvWvVYRg1rkDdc/eJkTBa6zzuhXyi
QHY7qca4R9gq55KRanPpsXI5nymfopjTX15YhmUPoYRlBtHci8nHc8iMai/lxKvR
HYqjQjBAMA4GA1UdDwEB/wQEAwIBhjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQW
BBSATNbrdP9JNqPV2Py1PsVq8JQdjDAKBggqhkjOPQQDAwNpADBmAjEA6ED/g94D
9J+uHXqnLrmvT/aDHQ4thQEd0dlq7A/Cr8deVl5c1RxYIigL9zC2L7F8AjEA8GE8
p/SgguMh1YQdc4acLa/KNJvxn7kjNuK8YAOdgLOaVsjh4rsUecrNIdSUtUlD
-----END CERTIFICATE-----
)";

std::mutex sharedMutex;
AppState shared{};
Extras extras{};
ChatterLines chatterLines{};
Page page = Page::Prices;
char askId[sizeof(Question::id)] = "";  // a question not sent yet

// Everything below is used only by the network task.
NetworkClientSecure client;
Link link = Link::WifiConnecting;
Wallet fresh;
char* body = nullptr;  // grows to the longest answer so far: a secure connection needs most of the free memory
size_t bodyRoom = 0;
uint8_t rx[1024];
size_t rxNext = 0;
size_t rxEnd = 0;
uint32_t requestAtMs = 0;
uint32_t responseMs = kResponseMs;

// When something was last tried and last fetched. Each is 0 for never.
struct Fetched {
  uint32_t triedAtMs, atMs;
  bool due(uint32_t nowMs, uint32_t keepMs) const {
    return (triedAtMs == 0 || nowMs - triedAtMs >= kExtrasRetryMs) && (atMs == 0 || nowMs - atMs >= keepMs);
  }
};
Fetched questionsFetched{};
Fetched linesFetched{};

bool isPlaceholder(const char* value) { return std::strncmp(value, "CHANGE_ME", 9) == 0; }

bool configured() {
  return WIFI_SSID[0] != '\0' && XTAL_API_KEY[0] != '\0' && !isPlaceholder(WIFI_SSID) &&
         !isPlaceholder(WIFI_PASSWORD) && !isPlaceholder(XTAL_API_KEY);
}

// Memory that can hold any data. ESP.getFreeHeap() also counts some that cannot, and once hid that this was too low.
unsigned heapLeft() { return heap_caps_get_free_size(MALLOC_CAP_8BIT); }
unsigned heapLow() { return heap_caps_get_minimum_free_size(MALLOC_CAP_8BIT); }

void setLink(Link next) {
  if (next == link) return;
  link = next;
  {
    std::lock_guard<std::mutex> lock(sharedMutex);
    shared.link = next;
  }
  Serial.printf("net: link %d, stack left %u, heap left %u, lowest %u\n", static_cast<int>(next),
                static_cast<unsigned>(uxTaskGetStackHighWaterMark(nullptr)), heapLeft(), heapLow());
}

void publish() {
  std::lock_guard<std::mutex> lock(sharedMutex);
  shared.wallet = fresh;
  shared.walletAtMs = millis();
  shared.hasWallet = true;
}

// The next byte of the answer, or -1 when the time is up or the connection is gone.
int nextByte() {
  while (rxNext == rxEnd) {
    if (millis() - requestAtMs > responseMs) return -1;
    const int count = client.read(rx, sizeof(rx));
    if (count > 0) {
      rxNext = 0;
      rxEnd = count;
    } else if (!client.connected()) {
      return -1;
    } else {
      delay(5);
    }
  }
  return rx[rxNext++];
}

// Reads one line without its line ending. A line that does not fit is cut short.
bool readLine(char* line, size_t size) {
  size_t length = 0;
  for (int c = nextByte(); c != '\n'; c = nextByte()) {
    if (c < 0) return false;
    if (c != '\r' && length + 1 < size) line[length++] = static_cast<char>(c);
  }
  line[length] = '\0';
  return true;
}

bool parseSize(const char* text, int base, size_t& out) {
  char* end = nullptr;
  out = std::strtoul(text, &end, base);
  return end != text;
}

// Adds `count` bytes to the body, or fails before going over the cap.
bool readBody(size_t count, size_t& length) {
  if (count > kMaxBody - length) return false;
  if (length + count > bodyRoom) {
    const size_t room = (length + count + 1023) / 1024 * 1024;
    char* bigger = static_cast<char*>(std::realloc(body, room));
    if (bigger == nullptr) return false;
    body = bigger;
    bodyRoom = room;
  }
  while (count-- > 0) {
    const int c = nextByte();
    if (c < 0) return false;
    body[length++] = static_cast<char>(c);
  }
  return true;
}

bool readChunks(size_t& length) {
  char line[32];
  size_t count = 0;
  while (true) {
    if (!readLine(line, sizeof(line)) || !parseSize(line, 16, count)) return false;
    if (count == 0) break;
    if (!readBody(count, length) || !readLine(line, sizeof(line)) || line[0] != '\0') return false;
  }
  do {
    if (!readLine(line, sizeof(line))) return false;
  } while (line[0] != '\0');
  return true;
}

// Sends the request on the open connection: a POST when there is `json` to send, otherwise a GET. Returns the HTTP
// status, or 0 without a complete answer. The body is read only for a 200. Redirects are never followed: that would
// send the key to another address.
int request(const char* path, const char* json, size_t& length) {
  length = 0;
  rxNext = rxEnd = 0;
  requestAtMs = millis();
  static char out[512];
  const int size =
      json == nullptr
          ? std::snprintf(out, sizeof(out), "GET %s%s\r\n", path, kHeaders)
          : std::snprintf(out, sizeof(out), "POST %s%sContent-Type: application/json\r\nContent-Length: %u\r\n\r\n%s",
                          path, kHeaders, static_cast<unsigned>(std::strlen(json)), json);
  if (size < 0 || static_cast<size_t>(size) >= sizeof(out)) return 0;
  if (client.write(reinterpret_cast<const uint8_t*>(out), size) != static_cast<size_t>(size)) return 0;

  char line[128];
  if (!readLine(line, sizeof(line)) || std::strncmp(line, "HTTP/1.1 ", 9) != 0) return 0;
  const int status = std::atoi(line + 9);
  if (status != 200) return status;

  bool chunked = false;
  bool sized = false;
  size_t bodySize = 0;
  while (true) {
    if (!readLine(line, sizeof(line))) return 0;
    if (line[0] == '\0') break;
    if (strncasecmp(line, "content-length:", 15) == 0) sized = parseSize(line + 15, 10, bodySize);
    if (strncasecmp(line, "transfer-encoding:", 18) == 0) chunked = strcasestr(line + 18, "chunked") != nullptr;
  }
  const bool complete = chunked ? readChunks(length) : sized && readBody(bodySize, length);
  return complete ? status : 0;
}

int fetch(const char* path, size_t& length) {
  responseMs = kResponseMs;
  int status = client.connected() ? request(path, nullptr, length) : 0;
  if (status == 0) {
    // No connection yet, or the server closed the idle one: try once on a new connection.
    client.stop();
    if (client.connect(kHost, 443, kConnectMs)) status = request(path, nullptr, length);
  }
  if (status != 200) {
    char why[96] = "";
    client.lastError(why, sizeof(why));
    Serial.printf("net: %s status %d, heap left %u, lowest %u, TLS: %s\n", path, status, heapLeft(), heapLow(), why);
    client.stop();  // the rest of the answer was not read
  }
  return status;
}

// Sent once, never repeated: each question counts toward the daily limit and costs money.
int post(const char* path, const char* json, size_t& length) {
  responseMs = kAnswerMs;
  int status = 0;
  if (client.connected() || client.connect(kHost, 443, kConnectMs)) status = request(path, json, length);
  if (status != 200) client.stop();
  return status;
}

void setAnswer(AskState state) {
  std::lock_guard<std::mutex> lock(sharedMutex);
  extras.answer.state = state;
}

// Does one thing the open page needs, if anything.
void serveExtras() {
  char id[sizeof(askId)];
  Page open;
  {
    std::lock_guard<std::mutex> lock(sharedMutex);
    std::memcpy(id, askId, sizeof(id));
    askId[0] = '\0';
    open = page;
  }
  size_t length = 0;
  const uint32_t now = std::max<uint32_t>(millis(), 1);
  if (id[0] != '\0') {
    char json[40];
    std::snprintf(json, sizeof(json), "{\"question\":\"%s\"}", id);
    const int status = post("/api/agent/ask", json, length);
    static char text[kAnswerSize];
    const bool good = status == 200 && parseAnswer(body, length, text);
    Serial.printf("net: question %d in %u ms, heap lowest %u\n", status, static_cast<unsigned>(millis() - now), heapLow());
    if (!good) return setAnswer(status == 429 ? AskState::DailyLimit : AskState::Failed);
    std::lock_guard<std::mutex> lock(sharedMutex);
    std::memcpy(extras.answer.text, text, sizeof(text));
    extras.answer.state = AskState::Answered;
  } else if (open == Page::Ask && questionsFetched.due(now, kQuestionsMs)) {
    questionsFetched.triedAtMs = now;
    const int status = fetch("/api/agent/ask", length);
    std::lock_guard<std::mutex> lock(sharedMutex);
    if (status == 200 && parseQuestions(body, length, extras.questions)) questionsFetched.atMs = now;
    extras.questionsFailed = extras.questions.count == 0;
  } else if (open == Page::Chatter && linesFetched.due(now, kLinesMs)) {
    linesFetched.triedAtMs = now;
    const int status = fetch("/api/agent/chatter", length);
    std::lock_guard<std::mutex> lock(sharedMutex);
    if (status == 200 && parseChatter(body, length, chatterLines)) linesFetched.atMs = now;
    Serial.printf("net: chatter %d, %u lines, heap lowest %u\n", status, static_cast<unsigned>(chatterLines.count), heapLow());
    extras.chatterFailed = chatterLines.count == 0;
  }
}

// Without Wi-Fi a waiting question cannot be sent. Say so instead of sending it much later.
void dropQuestion() {
  std::lock_guard<std::mutex> lock(sharedMutex);
  askId[0] = '\0';
  if (extras.answer.state == AskState::Waiting) extras.answer.state = AskState::Failed;
}

// Not WiFi.status(): the library leaves that at WL_CONNECTED after a disconnect with reason AUTH_EXPIRE.
bool online() { return WiFi.STA.hasIP(); }

void netTask(void*) {
  client.setCACert(kRoots);
  client.setHandshakeTimeout(kHandshakeSeconds);

  WiFi.persistent(false);  // before mode(), which is where the library chooses flash or RAM
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  bool wasOnline = false;
  uint32_t failures = 0;
  uint32_t wifiTriedAtMs = millis();

  while (true) {
    const uint32_t startedAtMs = millis();

    if (!online()) {
      setLink(wasOnline ? Link::WifiLost : Link::WifiConnecting);
      client.stop();
      dropQuestion();
      // The library reconnects after most failures, but gives up after some, such as a refused password.
      if (startedAtMs - wifiTriedAtMs >= kWifiRetryMs) {
        wifiTriedAtMs = startedAtMs;
        WiFi.reconnect();
      }
      delay(250);
      continue;
    }
    wasOnline = true;
    wifiTriedAtMs = startedAtMs;
    if (link == Link::WifiConnecting || link == Link::WifiLost) setLink(Link::Loading);

    size_t length = 0;
    const int status = fetch("/api/agent/wallet", length);
    if (!online()) continue;

    uint32_t waitMs = kPollMs;
    if (status == 200 && parseWallet(body, length, fresh)) {
      failures = 0;
      publish();
      setLink(Link::Live);
    } else if (status == 401 || status == 403) {
      failures = 0;
      waitMs = kSlowPollMs;
      setLink(status == 401 ? Link::KeyRefused : Link::AccountRefused);
    } else {
      // 5, 10, 20, then 30 seconds.
      waitMs = failures < 3 ? kPollMs << failures : kSlowPollMs;
      failures++;
      setLink(Link::Unavailable);
    }
    do {  // at least once, also when the prices took longer than the wait
      serveExtras();
      delay(50);
    } while (online() && millis() - startedAtMs < waitMs);
  }
}

}  // namespace

// Wi-Fi is the only radio used. Nothing here starts Bluetooth, and the framework frees its memory at boot because no
// Bluetooth library is linked. There is no access point and no server, so no port is open.
void netBegin() {
  const bool ready = configured();
  {
    std::lock_guard<std::mutex> lock(sharedMutex);
    shared.link = ready ? link : Link::SetupNeeded;
  }
  // Core 0 runs the Wi-Fi stack; the screen and buttons run on core 1.
  if (ready) xTaskCreatePinnedToCore(netTask, "net", kStackSize, nullptr, 1, nullptr, 0);
}

void netCopyState(AppState& out) {
  std::lock_guard<std::mutex> lock(sharedMutex);
  out = shared;
}

void netSetPage(Page next) {
  std::lock_guard<std::mutex> lock(sharedMutex);
  page = next;
}

void netCopyExtras(Extras& out) {
  std::lock_guard<std::mutex> lock(sharedMutex);
  out = extras;
}

void netAsk(const Question& question) {
  std::lock_guard<std::mutex> lock(sharedMutex);
  if (extras.answer.state == AskState::Waiting) return;
  extras.answer.state = AskState::Waiting;
  std::memcpy(askId, question.id, sizeof(askId));
}

void netStepChatter(Chatter& chatter, uint32_t nowMs) {
  std::lock_guard<std::mutex> lock(sharedMutex);
  if (chatterLines.count > 0) chatter.step(chatterLines, nowMs, esp_random);
}

}  // namespace xtal
