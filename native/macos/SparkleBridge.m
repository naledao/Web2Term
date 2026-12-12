#import <Foundation/Foundation.h>
#import <Sparkle/Sparkle.h>
#include <node_api.h>

// Sparkle calls the driver from AppKit, outside a Node handle scope. Re-enter
// Electron through Node-API, including when the call originated on the main thread.
static void deliver(napi_env env, napi_value callback, void *context, void *data) {
    NSString *message = CFBridgingRelease(data);
    if (!env) return;
    napi_value receiver, value;
    napi_get_undefined(env, &receiver);
    napi_create_string_utf8(env, message.UTF8String, NAPI_AUTO_LENGTH, &value);
    napi_call_function(env, receiver, callback, 1, &value, NULL);
}

@interface W2TDriver : NSObject <SPUUserDriver, SPUUpdaterDelegate>
@property(nonatomic, strong) SPUUpdater *updater;
@property(nonatomic, copy) NSDictionary *request;
@property(nonatomic, assign) napi_threadsafe_function completion;
@property(nonatomic, assign) BOOL matched;
@property(nonatomic, copy) NSString *failure;
@end

@implementation W2TDriver
- (void)finish:(NSString *)message {
    if (!_completion) return;
    void *data = (void *)CFBridgingRetain(message);
    if (napi_call_threadsafe_function(_completion, data, napi_tsfn_nonblocking) != napi_ok) CFRelease(data);
    napi_release_threadsafe_function(_completion, napi_tsfn_release);
    _completion = NULL;
    self.request = nil;
}

- (void)begin {
    self.matched = NO;
    self.failure = nil;
    if (!self.updater) {
        NSBundle *app = NSBundle.mainBundle;
        self.updater = [[SPUUpdater alloc] initWithHostBundle:app applicationBundle:app userDriver:self delegate:self];
        NSError *error = nil;
        if (![self.updater startUpdater:&error]) {
            self.updater = nil;
            [self finish:error.localizedDescription];
            return;
        }
        self.updater.automaticallyChecksForUpdates = NO;
        self.updater.automaticallyDownloadsUpdates = NO;
    }
    if ([self.request[@"install"] boolValue]) [self.updater checkForUpdates];
    else [self.updater checkForUpdateInformation];
}

- (NSString *)feedURLStringForUpdater:(SPUUpdater *)updater { return self.request[@"feed"]; }
- (BOOL)updater:(SPUUpdater *)updater shouldDownloadReleaseNotesForUpdate:(SUAppcastItem *)item { return NO; }
- (void)updater:(SPUUpdater *)updater didFindValidUpdate:(SUAppcastItem *)item {
    self.matched = item.signingValidationStatus == SPUAppcastSigningValidationStatusSucceeded &&
        [item.versionString isEqualToString:self.request[@"build"]] &&
        [item.displayVersionString isEqualToString:self.request[@"version"]] &&
        [item.fileURL.absoluteString isEqualToString:self.request[@"url"]] &&
        item.contentLength == [self.request[@"size"] unsignedLongLongValue] && !item.informationOnlyUpdate;
    if (!self.matched) self.failure = @"签名清单与所选 Mac 构建不匹配。";
}
- (void)updater:(SPUUpdater *)updater didFinishUpdateCycleForUpdateCheck:(SPUUpdateCheck)check error:(NSError *)error {
    NSString *failure = self.failure ?: error.localizedDescription;
    if (!failure && !self.matched) failure = @"未找到匹配的 Mac 更新。";
    if (!failure && [self.request[@"install"] boolValue]) failure = @"更新安装已中止，请重新检查。";
    [self finish:failure ?: @""];
}
- (void)showUpdateFoundWithAppcastItem:(SUAppcastItem *)item state:(SPUUserUpdateState *)state reply:(void (^)(SPUUserUpdateChoice))reply {
    BOOL install = self.matched && [self.request[@"install"] boolValue] && state.stage == SPUUserUpdateStageNotDownloaded;
    reply(install ? SPUUserUpdateChoiceInstall : SPUUserUpdateChoiceDismiss);
}
- (void)updater:(SPUUpdater *)updater willDownloadUpdate:(SUAppcastItem *)item withRequest:(NSMutableURLRequest *)request {
    // Change only the transport. The signed enclosure URL, length and signature remain intact.
    request.URL = [NSURL URLWithString:self.request[@"localDmg"]];
}
- (void)showReadyToInstallAndRelaunch:(void (^)(SPUUserUpdateChoice))reply {
    reply(SPUUserUpdateChoiceInstall);
}
- (void)showUpdaterError:(NSError *)error acknowledgement:(void (^)(void))ack {
    self.failure = error.localizedDescription;
    ack();
}
- (void)showUpdateNotFoundWithError:(NSError *)error acknowledgement:(void (^)(void))ack { ack(); }
- (void)showUpdatePermissionRequest:(SPUUpdatePermissionRequest *)request reply:(void (^)(SUUpdatePermissionResponse *))reply {
    reply([[SUUpdatePermissionResponse alloc] initWithAutomaticUpdateChecks:NO sendSystemProfile:NO]);
}
- (void)showUserInitiatedUpdateCheckWithCancellation:(void (^)(void))cancel {}
- (void)showUpdateReleaseNotesWithDownloadData:(SPUDownloadData *)data {}
- (void)showUpdateReleaseNotesFailedToDownloadWithError:(NSError *)error {}
- (void)showDownloadInitiatedWithCancellation:(void (^)(void))cancel {}
- (void)showDownloadDidReceiveExpectedContentLength:(uint64_t)length {}
- (void)showDownloadDidReceiveDataOfLength:(uint64_t)length {}
- (void)showDownloadDidStartExtractingUpdate {}
- (void)showExtractionReceivedProgress:(double)progress {}
- (void)showInstallingUpdateWithApplicationTerminated:(BOOL)terminated retryTerminatingApplication:(void (^)(void))retry {}
- (void)showUpdateInstalledAndRelaunched:(BOOL)relaunched acknowledgement:(void (^)(void))ack { ack(); }
- (void)dismissUpdateInstallation {}
@end

static W2TDriver *driver;
static napi_value run(napi_env env, napi_callback_info info) {
    size_t count = 2, length = 0;
    napi_value args[2], name;
    napi_get_cb_info(env, info, &count, args, NULL, NULL);
    if (!NSThread.isMainThread || driver.completion || driver.updater.sessionInProgress || count != 2 ||
        napi_get_value_string_utf8(env, args[0], NULL, 0, &length) != napi_ok) {
        napi_throw_error(env, NULL, "Invalid or concurrent Sparkle request");
        return NULL;
    }
    NSMutableData *json = [NSMutableData dataWithLength:length + 1];
    napi_get_value_string_utf8(env, args[0], json.mutableBytes, length + 1, NULL);
    json.length = length;
    NSDictionary *request = [NSJSONSerialization JSONObjectWithData:json options:0 error:NULL];
    napi_threadsafe_function completion;
    napi_create_string_utf8(env, "Sparkle", NAPI_AUTO_LENGTH, &name);
    if (![request isKindOfClass:NSDictionary.class] ||
        napi_create_threadsafe_function(env, args[1], NULL, name, 0, 1, NULL, NULL, NULL, deliver, &completion) != napi_ok) {
        napi_throw_error(env, NULL, "Could not initialize Sparkle request");
        return NULL;
    }
    if (!driver) driver = [W2TDriver new];
    driver.request = request;
    driver.completion = completion;
    [driver begin];
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_value method, build;
    NSString *version = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"];
    napi_create_string_utf8(env, version.UTF8String, NAPI_AUTO_LENGTH, &build);
    napi_set_named_property(env, exports, "build", build);
    napi_create_function(env, "run", NAPI_AUTO_LENGTH, run, NULL, &method);
    napi_set_named_property(env, exports, "run", method);
    return exports;
}
