import Foundation

/// One loader per trusted host document. All methods and delegate callbacks use the main queue.
/// Deliberately not WebKit's cookie jar: no credentials, persistent cookies, or authentication UI.
final class ResourceLoader: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
    static let maximumBodyBytes = 1_048_576
    static let maximumResponseBytes = 16 * 1_048_576
    static let maximumRequests = 32
    static let timeout: TimeInterval = 25
    static let allowedHeaders: Set<String> = [
        "accept", "accept-language", "content-type", "cache-control", "pragma", "range",
        "if-modified-since", "if-none-match"
    ]

    struct Reply {
        let data: Data
        let response: HTTPURLResponse
        let redirected: Bool
    }

    private final class Pending {
        let token: String
        let completion: (Result<Reply, Error>) -> Void
        /// 原始请求：超时重试时沿用同一请求（仅 GET）
        let request: URLRequest
        /// 已重试次数：GET 首次超时最多补一次
        var retries = 0
        /// 当前这一轮的截止时间；重试时重置
        var deadline = Date().addingTimeInterval(ResourceLoader.timeout)
        var data = Data()
        var response: HTTPURLResponse?
        var redirects = 0
        var task: URLSessionDataTask?
        var timer: DispatchWorkItem?
        init(token: String, request: URLRequest, completion: @escaping (Result<Reply, Error>) -> Void) {
            self.token = token
            self.request = request
            self.completion = completion
        }
    }
    private var pending: [Int: Pending] = [:]
    private var tokens: [String: Int] = [:]
    private var session: URLSession!

    override init() {
        super.init()
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = Self.timeout
        config.timeoutIntervalForResource = Self.timeout
        config.httpMaximumConnectionsPerHost = 6
        session = URLSession(configuration: config, delegate: self, delegateQueue: .main)
    }

    static func error(_ text: String, code: Int = NSURLErrorBadURL) -> NSError {
        NSError(domain: "AuroraResource", code: code, userInfo: [NSLocalizedDescriptionKey: text])
    }

    static func validURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
              url.absoluteString.utf8.count <= 16_384 else { return false }
        return url.port.map { (1...65535).contains($0) } ?? true
    }

    static func request(url: URL, method: String, headers: [String: String], body: String?) throws -> URLRequest {
        guard validURL(url) else { throw error("Only credential-free HTTP(S) URLs are supported") }
        guard method == "GET" || method == "POST" else { throw error("Only GET and POST are supported") }
        guard headers.count <= 24 else { throw error("Too many request headers") }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.setValue(AuroraKernelBridge.userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", forHTTPHeaderField: "Accept")
        request.setValue("zh-CN,zh;q=0.9,en;q=0.8", forHTTPHeaderField: "Accept-Language")
        for (name, value) in headers {
            guard allowedHeaders.contains(name.lowercased()), name.utf8.count <= 64,
                  value.utf8.count <= 8192, !value.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else {
                throw error("Unsupported or invalid request header: \(name)")
            }
            request.setValue(value, forHTTPHeaderField: name)
        }
        if let body = body {
            guard method == "POST" else { throw error("GET cannot have a request body") }
            guard body.utf8.count <= maximumBodyBytes else { throw error("Request body exceeds 1 MiB") }
            request.httpBody = Data(body.utf8)
            if request.value(forHTTPHeaderField: "Content-Type") == nil {
                request.setValue("text/plain;charset=UTF-8", forHTTPHeaderField: "Content-Type")
            }
        }
        return request
    }

    func load(token: String, request: URLRequest, completion: @escaping (Result<Reply, Error>) -> Void) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard tokens[token] == nil, pending.count < Self.maximumRequests else {
            completion(.failure(Self.error("Duplicate token or too many in-flight requests")))
            return
        }
        guard let url = request.url, Self.validURL(url) else {
            completion(.failure(Self.error("Invalid request URL")))
            return
        }
        start(Pending(token: token, request: request, completion: completion))
    }

    /// 发起（或重试）一次请求：重置本轮数据与计时，token 保持不变
    private func start(_ item: Pending) {
        item.data = Data()
        item.response = nil
        item.redirects = 0
        item.deadline = Date().addingTimeInterval(Self.timeout)
        let task = session.dataTask(with: item.request)
        item.task = task
        pending[task.taskIdentifier] = item
        tokens[item.token] = task.taskIdentifier
        let timer = DispatchWorkItem { [weak self] in
            self?.finish(task.taskIdentifier, result: .failure(Self.error("Resource deadline exceeded", code: NSURLErrorTimedOut)))
        }
        item.timer = timer
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.timeout, execute: timer)
        task.resume()
    }

    func cancel(token: String) {
        if let id = tokens[token] { finish(id, result: .failure(Self.error("Request aborted", code: NSURLErrorCancelled))) }
    }

    func cancelAll() {
        for id in Array(pending.keys) { finish(id, result: .failure(Self.error("Host document replaced", code: NSURLErrorCancelled))) }
    }

    /// URLSession retains its delegate; the owner must call invalidate when tearing down a tab.
    func invalidate() {
        cancelAll()
        session.invalidateAndCancel()
    }

    private func finish(_ id: Int, result: Result<Reply, Error>) {
        guard let item = pending.removeValue(forKey: id) else { return }
        tokens.removeValue(forKey: item.token)
        item.timer?.cancel()
        item.task?.cancel()
        // GET 首次超时补一次：瞬时网络抖动不必直接落到错误页。
        if case .failure(let error) = result, shouldRetry(item, error) {
            item.retries += 1
            auroraDebugLog("RETRY timeout \(item.request.url?.absoluteString ?? "")")
            start(item)
            return
        }
        item.completion(result)
    }

    /// 仅对 GET 的首次超时重试；POST 与非超时错误不重试，避免重复提交或掩盖真实错误。
    private func shouldRetry(_ item: Pending, _ error: Error) -> Bool {
        let ns = error as NSError
        return item.retries == 0
            && ns.code == NSURLErrorTimedOut
            && (item.request.httpMethod ?? "GET") == "GET"
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let item = pending[dataTask.taskIdentifier], let http = response as? HTTPURLResponse,
              let url = http.url, Self.validURL(url), http.expectedContentLength <= Int64(Self.maximumResponseBytes) else {
            completionHandler(.cancel)
            finish(dataTask.taskIdentifier, result: .failure(Self.error("Non-HTTP or oversized response")))
            return
        }
        item.response = http
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let item = pending[dataTask.taskIdentifier] else { return }
        guard data.count <= Self.maximumResponseBytes - item.data.count, Date() < item.deadline else {
            finish(dataTask.taskIdentifier, result: .failure(Self.error("Response size/time budget exceeded")))
            return
        }
        item.data.append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let item = pending[task.taskIdentifier] else { return }
        if let error = error { finish(task.taskIdentifier, result: .failure(error)) }
        else if let response = item.response {
            finish(task.taskIdentifier, result: .success(Reply(data: item.data, response: response, redirected: item.redirects > 0)))
        } else { finish(task.taskIdentifier, result: .failure(Self.error("Missing HTTP response"))) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let item = pending[task.taskIdentifier], let target = request.url, Self.validURL(target),
              let source = response.url, item.redirects < 8, Date() < item.deadline,
              !(source.scheme?.lowercased() == "https" && target.scheme?.lowercased() == "http") else {
            completionHandler(nil)
            finish(task.taskIdentifier, result: .failure(Self.error("Unsafe redirect, redirect limit, or deadline exceeded")))
            return
        }
        // Follow URLSession's 301/302/303 POST -> GET policy. Never leak a replayed 307/308 body cross-origin.
        let sameOrigin = source.scheme?.lowercased() == target.scheme?.lowercased()
            && source.host?.lowercased() == target.host?.lowercased()
            && (source.port ?? (source.scheme == "https" ? 443 : 80)) == (target.port ?? (target.scheme == "https" ? 443 : 80))
        var safeRequest = request
        let sourceMethod = task.currentRequest?.httpMethod ?? task.originalRequest?.httpMethod ?? "GET"
        if sourceMethod == "POST" && [301, 302, 303].contains(response.statusCode) {
            safeRequest.httpMethod = "GET"
        }
        guard safeRequest.httpMethod == "GET" || (safeRequest.httpMethod == "POST" && sameOrigin) else {
            completionHandler(nil)
            finish(task.taskIdentifier, result: .failure(Self.error("Cross-origin POST redirect is not supported")))
            return
        }
        if safeRequest.httpMethod == "POST" {
            safeRequest.httpBody = request.httpBody ?? task.currentRequest?.httpBody ?? task.originalRequest?.httpBody
        }
        safeRequest.httpShouldHandleCookies = false
        safeRequest.setValue(nil, forHTTPHeaderField: "Cookie")
        safeRequest.setValue(nil, forHTTPHeaderField: "Authorization")
        safeRequest.setValue(nil, forHTTPHeaderField: "Proxy-Authorization")
        if safeRequest.httpMethod == "GET" {
            safeRequest.httpBody = nil
            safeRequest.setValue(nil, forHTTPHeaderField: "Content-Type")
            safeRequest.setValue(nil, forHTTPHeaderField: "Content-Length")
        }
        item.redirects += 1
        completionHandler(safeRequest)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust {
            completionHandler(.performDefaultHandling, nil)
        } else { completionHandler(.cancelAuthenticationChallenge, nil) }
    }
}
